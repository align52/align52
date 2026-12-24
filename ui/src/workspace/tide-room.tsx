import type { ComponentChildren } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { idle } from '../frame.ts';
import { CELL } from '../kit/dither.ts';
import { motionAllowed, onMotionStop, timing } from '../motion/timing.ts';
import { phases, tidePixels, waves } from './tide.ts';
import { directory, directoryPath } from './folder-drop.ts';

// Paint five swatches with the window's actual colours.
function palette(wave: Element, layer: number) {
  const c = document.createElement('canvas');
  c.width = 5; c.height = 1;
  const g = c.getContext('2d', {willReadFrequently:true})!;
  const style = getComputedStyle(wave);
  g.fillStyle = style.getPropertyValue('--bg').trim();
  g.fillRect(1,0,1,1);
  g.fillRect(3,0,2,1);
  g.fillStyle = style.fill;
  g.globalAlpha = .28;
  g.fillRect(2,0,2,1);
  g.globalAlpha = [.35,.58,.84][layer]!;
  g.fillRect(4,0,1,1);
  return new Uint32Array(g.getImageData(0,0,5,1).data.buffer);
}

let entryTiming: ReturnType<typeof timing> | undefined;
let colours: { theme?:string; inks:Uint32Array[] } | undefined;
type Grid = { cols:number; rows:number; inks?:Uint32Array[]; images:ImageData[] };
// Reuse recent grids when returning to a pane size. Never cache the DOM.
const grids: Grid[] = [];
function grid(cols:number, rows:number) {
  const index = grids.findIndex(g => g.cols === cols && g.rows === rows);
  const item:Grid = index < 0 ? {cols, rows, images:[]} : grids.splice(index,1)[0]!;
  grids.unshift(item);
  if (grids.length > 2) grids.pop();
  return item;
}

// A first open from the terminal can reuse the geometry and palette. The ResizeObserver always wins if the actual dimensions differ.
export function prepareTide() {
  entryTiming ??= timing('--t-pane-in');
  const pane = document.querySelector<HTMLElement>('.pane.focus');
  if (!pane || pane.querySelector('.tide') || document.hidden) return;
  const height = pane.clientHeight - parseFloat(getComputedStyle(pane).getPropertyValue('--tab-h'));
  const cols = Math.ceil(pane.clientWidth / CELL);
  const rows = Math.floor(Math.min(height - 420, height * .35) / CELL);
  if (cols <= 0 || !(rows > 0) || rows > 256) return;
  const cache = grid(cols,rows);
  // Resolve the real theme once while idle. The same CSS supplies the
  // colours at first paint and after a theme change.
  const theme = document.documentElement.dataset.theme;
  if (!colours || colours.theme !== theme) {
    const sample = document.createElement('div');
    sample.className = 'tide';
    sample.hidden = true;
    for (const _ of waves) {
      const wave = document.createElement('div');
      wave.className = 'wave';
      sample.append(wave);
    }
    pane.append(sample);
    colours = {theme, inks:[...sample.children].map(palette)};
    sample.remove();
  }
  if (cache.inks !== colours.inks) { cache.inks = colours.inks; cache.images = []; }
  for (let layer = 0; layer < waves.length; ++layer) {
    const i = layer * phases.length;
    if (cache.images[i]) continue;
    const image = cache.images[i] = new ImageData(cols,rows);
    tidePixels(new Uint32Array(image.data.buffer),cols,rows,layer,0,colours.inks[layer]!);
  }
}
function observeField(field: HTMLElement) {
  let cols = 0, rows = 0, waking = false;
  const layers = [...field.children];
  let prepared = false;
  let cancel: (()=>void) | undefined;
  function draw(onlyWake = false) {
    if (!cols || !rows) return;
    const theme = document.documentElement.dataset.theme;
    if (!colours || colours.theme !== theme) colours = {theme, inks:layers.map(palette)};
    const {inks} = colours;
    const cache = grid(cols,rows);
    if (cache.inks !== inks) { cache.inks = inks; cache.images = []; }
    for (const [layer,wave] of layers.entries()) for (const phase of phases) {
      // No invisible wake is drawn on entry or while resizing at rest.
      if (onlyWake ? !phase : phase && !waking) continue;
      const i = layer * phases.length + phase;
      let image = cache.images[i];
      if (!image) {
        image = cache.images[i] = new ImageData(cols, rows);
        tidePixels(new Uint32Array(image.data.buffer),cols,rows,layer,phase,inks[layer]!);
      }
      const canvas = wave.children[phase] as HTMLCanvasElement;
      // Changing intrinsic dimensions during ResizeObserver delivery starts
      // another layout. Reuse the backing store as the pane shrinks or grows.
      if (canvas.width < cols) canvas.width = 256 * Math.ceil(cols / 256);
      if (canvas.height < rows) canvas.height = rows;
      // The pixels already live on the CPU. Avoid a GPU surface and
      // upload fence for every small backing store.
      const g = canvas.getContext('2d',{willReadFrequently:true})!;
      g.clearRect(0,0,canvas.width,canvas.height);
      g.putImageData(image,0,canvas.height - rows);
    }
  }
  const prepare = () => {
    if (!prepared) draw(true);
    prepared = true;
  };
  const redraw = () => {
    cancel?.();
    draw();
    prepared = waking;
    if (!prepared && cols && rows && motionAllowed() && !document.hidden)
      cancel = idle(() => { if (document.hasFocus() && !document.hidden && motionAllowed()) prepare(); });
  };
  const observer = new ResizeObserver(entries => {
    const box = entries[0]!.contentRect;
    const w = Math.ceil(box.width / CELL), h = Math.floor(box.height / CELL);
    if (cols === w && rows === h) return;
    cols = w; rows = h;
    redraw();
  });
  const theme = new MutationObserver(redraw);
  theme.observe(document.documentElement, {attributes:true, attributeFilter:['data-theme']});
  observer.observe(field);
  return {
    wake() { waking = true; prepare(); },
    rest() { waking = false; },
    disconnect() { cancel?.(); observer.disconnect(); theme.disconnect(); },
  };
}

type State = { active: boolean; motion: boolean };

function mount(room: HTMLElement, state: State) {
  const field = room.querySelector<HTMLElement>('.tide')!;
  const observer = observeField(field);
  const tracks = new Set<Animation>();
  let unwatch: (() => void) | undefined;
  function stop() {
    unwatch?.();
    unwatch = undefined;
    for (const track of tracks) track.cancel();
    tracks.clear();
    observer.rest();
  }
  const pulse = entryTiming ??= timing('--t-pane-in');
  function paint(el: Element, opacity: number[]) {
    // A media change can arrive before Preact has published the new level.
    // Cancel WAAPI on that change, and release the listener with the last track.
    unwatch ??= onMotionStop(stop);
    const animation = el.animate({ opacity }, pulse);
    tracks.add(animation);
    const release = () => { if (tracks.delete(animation) && !tracks.size) stop(); };
    animation.finished.then(release, release);
  }
  function wake() {
    if (!front || !state.motion || document.visibilityState !== 'visible' || !motionAllowed() || tracks.size) return;
    observer.wake();
    // Complementary weights keep a shared cell at full brightness. Both
    // drawings end at their ordinary opacities, with no retained clock.
    field.querySelectorAll('.wave').forEach(wave => {
      paint(wave.children[0]!, [1, 0, 1]);
      paint(wave.children[1]!, [0, 1, 0]);
    });
  }
  let focused = document.hasFocus();
  let front = focused && state.active;
  const sync = () => {
    const was = front;
    front = focused && state.active;
    if (!front || !state.motion || document.visibilityState !== 'visible') stop();
    else if (!was) wake();
  };
  if (front && state.motion && document.visibilityState === 'visible') {
    paint(field, [0, 1]);
    const mark = room.querySelector('.wordmark');
    if (mark) paint(mark, [0, 1]);
  }
  const focus = () => { focused = true; sync(); };
  const blur = () => { focused = false; sync(); };
  const activation = (event: Event) => {
    state = {...state, active:(event as CustomEvent<boolean>).detail};
    sync();
  };
  room.addEventListener('activation', activation);
  window.addEventListener('focus', focus);
  window.addEventListener('blur', blur);
  document.addEventListener('visibilitychange', sync);
  return {
    wake,
    update(next: State) { state = next; sync(); },
    dispose() {
      stop();
      observer.disconnect();
      room.removeEventListener('activation', activation);
      window.removeEventListener('focus', focus);
      window.removeEventListener('blur', blur);
      document.removeEventListener('visibilitychange', sync);
    },
  };
}

type FolderDrop = (path?: string) => void;

export function TideRoom({ children, motion, active, onFolder, kind }: State & { kind?: 'draft' | 'welcome'; children: ComponentChildren; onFolder?: FolderDrop }) {
  const room = useRef<HTMLDivElement>(null);
  const controller = useRef<ReturnType<typeof mount> | null>(null);
  useLayoutEffect(() => {
    const tide = mount(room.current!, { active, motion });
    controller.current = tide;
    return () => tide.dispose();
  }, []);
  useLayoutEffect(() => controller.current?.update({ active, motion }), [active, motion]);

  const [folder, show] = useState<string | null>(null);
  useLayoutEffect(() => {
    if (!onFolder) { show(null); return; }
    let over = false, depth = 0;
    const clear = () => { depth = 0; over = false; show(null); };
    const drag = (e: DragEvent) => {
      const data = e.dataTransfer;
      if (!data || !Array.from(data.types).includes('Files')) return;
      // Let the browser expose the protected entry at drop. Ordinary files
      // never produce an invitation and never navigate the workspace.
      e.preventDefault();
      if (e.type === 'dragenter') depth++;
      const dir = directory(data);
      if (e.type === 'drop') {
        clear();
        if (dir) onFolder(directoryPath(dir.item.getAsFile(), dir.name));
      } else if (dir) {
        data.dropEffect = 'copy';
        if (!over) {
          // A leave and re-entry can fall between paints. Establish the
          // invitation's restored opacity before starting the new fade.
          const invitation = room.current?.querySelector('.empty-window');
          if (invitation) void getComputedStyle(invitation).opacity;
          controller.current?.wake();
        }
        over = true;
        show(dir.name ?? '');
      }
    };
    // Entering a descendant yields a second enter before the previous leave,
    // sometimes without a relatedTarget for external drags.
    const leave = () => { if (--depth <= 0) clear(); };
    const hidden = () => { if (document.hidden) clear(); };
    document.addEventListener('visibilitychange', hidden);
    window.addEventListener('dragenter', drag);
    window.addEventListener('dragover', drag);
    window.addEventListener('dragleave', leave);
    window.addEventListener('dragend', clear);
    window.addEventListener('drop', drag);
    window.addEventListener('blur', clear);
    return () => {
      document.removeEventListener('visibilitychange', hidden);
      window.removeEventListener('dragenter', drag);
      window.removeEventListener('dragover', drag);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('dragend', clear);
      window.removeEventListener('drop', drag);
      window.removeEventListener('blur', clear);
    };
  }, [onFolder]);

  return <div ref={room} class="room tide-room" data-room={kind} data-drop={folder !== null && !!onFolder || undefined}>
    <div class="tide" aria-hidden="true">
      {waves.map((_, i) => <div key={i} class="wave">
        {phases.map(phase => <canvas key={phase} width={512} height={110} style={{opacity:phase ? 0 : 1}}/>)}
      </div>)}
    </div>
    {children}
    {folder !== null && onFolder && <div class="folder-drop" role="status">
      <b>Drop folder</b>{folder && <span>{folder}</span>}
    </div>}
  </div>;
}
