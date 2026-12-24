import { Field } from '../kit/index.ts';
import { Key as ActionKey } from '../kit/key.tsx';
// The board pen and the sketch editor share the shape tools, line weights and colour picker.
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { I } from '../ui.tsx';
import { PenGlyph, WeightGlyph, penTools, weights, type PenTool } from './shapes.tsx';
import './drawing-bar.css';

export type Swatch = { value: string; name: string };
/** A hue as a colour that reads on the dark board: the hex the colour field adds. */
export function hueColour(hue: number) {
  const s = 0.62, l = 0.66;
  const k = (n: number) => (n + hue / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return '#' + [f(0), f(8), f(4)].map((v) => Math.round(v * 255).toString(16).padStart(2, '0')).join('');
}
export const validHex = (s: string) => /^#[0-9a-f]{6}$/i.test(s.trim());

export function DrawingBar({ tool, pick, weight, weigh, palette, color, choose, add, done, children }: {
  tool: PenTool;
  pick: (tool: PenTool) => void;
  weight: number;
  weigh: (weight: number) => void;
  palette: Swatch[];
  color: number;
  choose: (index: number) => void;
  add: (hex: string) => void;
  done?: () => void;
  children?: preact.ComponentChildren;
}) {
  const [adding, setAdding] = useState(false);
  return (
    <div class="drawing-bar" role="toolbar" aria-label="Drawing" onPointerDown={(e) => e.stopPropagation()}>
      <div class="bar-keys" role="group" aria-label="Shape">
        {penTools.map((t) => (
          <ActionKey square key={t.tool} type="button" class="bar-key" data-pen={t.tool} aria-pressed={tool === t.tool}
            aria-label={t.name} aria-keyshortcuts={t.key} title={t.name + ' (' + t.key + ')'} onClick={() => pick(t.tool)}>
            <PenGlyph tool={t.tool} />
          </ActionKey>
        ))}
      </div>
      <div class="bar-keys" role="group" aria-label="Line weight">
        {weights.map((w) => (
          <ActionKey square key={w} type="button" class="bar-key" data-weight={w} aria-pressed={weight === w}
            aria-label={['Thin', 'Medium', 'Bold'][w - 1] + ' line'} title={['Thin', 'Medium', 'Bold'][w - 1] + ' line'} onClick={() => weigh(w)}>
            <WeightGlyph weight={w} />
          </ActionKey>
        ))}
      </div>
      <div class="bar-keys bar-colours" role="group" aria-label="Colour">
        {palette.map((c, i) => (
          <button key={c.value + i} type="button" class="ink" style={{ '--ink': c.value }} aria-label={'Draw in ' + c.name.toLowerCase()}
            title={c.name} aria-pressed={color === i} onClick={() => choose(i)} />
        ))}
        <ActionKey square type="button" class="bar-key" aria-label="Add colour" title="Add colour" aria-expanded={adding} onClick={() => setAdding(!adding)}>
          <I n="plus" />
        </ActionKey>
      </div>
      {children}
      {done && (
        <ActionKey type="button" class="btn bar-done" aria-keyshortcuts="Escape" onClick={done}>
          <span>Done drawing</span><kbd>esc</kbd>
        </ActionKey>
      )}
      {adding && <ColourField close={() => setAdding(false)} add={(hex) => (add(hex), setAdding(false))} />}
    </div>
  );
}

/** The app's own colour field: a hue bar (Settings › Appearance's) and a hex field, under the bar's Add colour. It
 *  floats on its own ground in the top layer, so the bar stays one flat ground with nothing boxed inside it. */
function ColourField({ add, close }: { add: (hex: string) => void; close: () => void }) {
  const [hue, setHue] = useState(200);
  const [hex, setHex] = useState(hueColour(200));
  const field = useRef<HTMLInputElement>(null);
  const ground = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ground.current!;
    const key = el.parentElement?.querySelector<HTMLElement>('[aria-label="Add colour"]');
    try { el.showPopover(); } catch { /* An engine without popovers keeps it in place. */ }
    const place = () => {
      const bar = el.parentElement!.getBoundingClientRect(), k = key?.getBoundingClientRect() ?? bar;
      const left = Math.max(8, Math.min(k.left, innerWidth - el.offsetWidth - 8));
      el.style.left = left + 'px';
      el.style.top = bar.bottom + 4 + 'px';
    };
    place();
    field.current?.focus({ preventScroll: true });
    addEventListener('resize', place);
    return () => removeEventListener('resize', place);
  }, []);
  const ok = validHex(hex);
  return (
    <div ref={ground} popover="manual" class="colour-field" role="group" aria-label="New colour"
      onKeyDown={(e) => {
        if (e.key === 'Escape') (e.preventDefault(), e.stopPropagation(), close());
      }}>
      <i class="sw colour-sample" style={{ background: ok ? hex : 'transparent' }} />
      <input ref={field} class="hue" type="range" min={0} max={359} aria-label="Hue" value={hue} style={{ '--hue': hue }}
        onInput={(e) => {
          const h = Number(e.currentTarget.value);
          setHue(h);
          setHex(hueColour(h));
        }} />
      <Field size="compact" face="num" class="colour-hex-field" inputClass="colour-hex" hint="Colour as hex" placeholder="#000000"
        maxLength={7} value={hex} refused={!ok}
        onInput={(v) => setHex(v.startsWith('#') ? v : '#' + v)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && ok) (e.preventDefault(), add(hex.toLowerCase()));
        }} />
      <ActionKey type="button" class="btn" disabled={!ok} onClick={() => add(hex.toLowerCase())}>Add colour</ActionKey>
    </div>
  );
}
