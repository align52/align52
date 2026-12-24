import { listen } from '@tauri-apps/api/event';
import { invoke } from '@tauri-apps/api/core';
import { liveSurfaceObscured, watchLiveSurfaceVisibility } from './live-surface.ts';
import { useEffect, useRef } from 'preact/hooks';

type SurfaceAction =
  | { kind: 'open'; document: string; bounds: DOMRect; preview?: boolean; visible?: boolean }
  | { kind: 'server'; address: string; preview_id?: string; bounds: DOMRect; visible?: boolean }
  | { kind: 'move'; bounds: DOMRect }
  | { kind: 'visible'; visible: boolean }
  | { kind: 'close' | 'reload' };
let surfaceQueue: Promise<unknown> = Promise.resolve();
function surface(run: string, action: SurfaceAction) {
  const next = surfaceQueue.then(() => invoke('page_surface', { run, action }));
  surfaceQueue = next.catch(() => {});
  return next;
}

export function LiveSurface({
  server = false, reload = 0, previewId,
  prepare,
  onError,
  onSnapshot, onOpened,
}: {
  server?: boolean; reload?: number; previewId?: string;
  prepare: () => Promise<string>;
  onError: (message: string) => void;
  onSnapshot?: (value: string) => void;
  onOpened?: () => void;
}) {
  const slot = useRef<HTMLDivElement>(null);
  const child = useRef('');
  const previous = useRef(reload);
  useEffect(() => {
    if (previous.current !== reload && child.current) void surface(child.current,{kind:'reload'}).catch(e=>callbacks.current.onError(String(e)));
    previous.current = reload;
  },[reload]);
  const callbacks = useRef({ onSnapshot, onError, onOpened });
  callbacks.current = { onSnapshot, onError, onOpened };
  useEffect(() => {
    if (!slot.current) return;
    const target = slot.current,
      doc = target.ownerDocument,
      run = crypto.randomUUID();
    let unsubscribe: (() => void) | undefined;
    let active = true,
      opened = false,
      visible = !liveSurfaceObscured(doc);
    const resize = () => {
      if (!opened || !active || !visible) return;
      const bounds = target.getBoundingClientRect();
      if (bounds.width < 1 || bounds.height < 1) return;
      void surface(run, { kind: 'move', bounds }).catch(fail);
    };
    const fail = (e: unknown) => {
      if (active) callbacks.current.onError(String(e));
    };
    const stopOverlayWatch = watchLiveSurfaceVisibility(doc, (next) => {
      visible = next;
      if (!opened || !active) return;
      void surface(run, { kind: 'visible', visible }).catch(fail);
      if (visible) resize();
    });
    const observer = new ResizeObserver(resize);
    observer.observe(target);
    window.addEventListener('resize', resize);
    window.addEventListener('scroll', resize, true);
    void prepare()
      .then(async (document) => {
        if (callbacks.current.onSnapshot || previewId) {
          const stop = await listen<{ kind: 'error' | 'snapshot'; value: string }>(
            'page-preview-' + run,
            (e) => {
              if (!active) return;
              if (e.payload.kind === 'error') callbacks.current.onError(e.payload.value);
              else callbacks.current.onSnapshot?.(e.payload.value);
            },
          );
          if (!active) {
            stop();
            return;
          }
          unsubscribe = stop;
        }
        if (!active) return;
        opened = true;
        child.current = run;
        visible = !liveSurfaceObscured(doc);
        await surface(run, server ? {kind:'server', address:document, preview_id:previewId, bounds:target.getBoundingClientRect(), visible} : {
          kind: 'open',
          document,
          preview: !!callbacks.current.onSnapshot,
          bounds: target.getBoundingClientRect(),
          visible,
        });
        if (active) callbacks.current.onOpened?.();
      })
      .catch(fail);
    return () => {
      active = false;
      child.current = '';
      unsubscribe?.();
      stopOverlayWatch();
      observer.disconnect();
      window.removeEventListener('resize', resize);
      window.removeEventListener('scroll', resize, true);
      if (opened) void surface(run, { kind: 'close' }).catch(() => {});
    };
  }, [prepare, server, previewId]);
  return <div ref={slot} class="page-live-surface" aria-label={server ? "Running dev server" : "Running page"} />;
}
