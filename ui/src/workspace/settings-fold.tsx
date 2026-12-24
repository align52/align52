import type { ComponentChildren } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';

/** The clip stays mounted so CSS can reverse it in place. A closing body is
 *  paint only. Drop it when its own grid transition ends or Still cancels it. */
export function SettingsFold({open, children}: {open: boolean; children: ComponentChildren}) {
  const clip = useRef<HTMLDivElement>(null);
  const [present, keep] = useState(open);
  useLayoutEffect(() => {
    if (open) { keep(true); return; }
    if (!present) return;
    const transition = clip.current!.getAnimations().find(a =>
      'transitionProperty' in a && a.transitionProperty === 'grid-template-rows');
    if (!transition) { keep(false); return; }
    let current = true;
    const shut = () => { if (current) keep(false); };
    void transition.finished.then(shut, shut);
    // On reversal the same body is live again. Its cancelled close must not
    // unmount it or interfere with a subsequent close.
    return () => { current = false; };
  }, [open]);
  return <div ref={clip} class="settings-fold" data-open={open || undefined} inert={!open} aria-hidden={!open || undefined}>
    <div>{(open || present) && children}</div>
  </div>;
}
