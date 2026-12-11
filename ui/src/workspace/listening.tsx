import { createPortal } from 'preact/compat';
import { useLayoutEffect, useRef } from 'preact/hooks';
import { BrandMark } from '../brand.tsx';
import { Key } from '../kit/key.tsx';
import { cancel, talk } from '../speech/record.ts';
import { call, fail, open } from './model.ts';
import { standaloneSession } from './new-session.tsx';

export function Listening() {
  const node = useRef<HTMLDivElement>(null);
  const to = talk.destination, error = talk.said;
  useLayoutEffect(() => {
    const el = node.current;
    if (!el || !to) return;
    el.showPopover();
    const position = () => {
      if (!to.element.isConnected) { cancel(); return; }
      const caret = to.caret();
      const left = error ? Math.min(caret.x, innerWidth - el.offsetWidth - 4) : caret.x;
      el.style.left = Math.max(0, left) + 'px';
      el.style.top = Math.max(0, Math.min(innerHeight - el.offsetHeight,
        error ? caret.bottom + 4 : caret.top + (caret.height-el.offsetHeight)/2)) + 'px';
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(to.element);
    const terminal = to.element.closest('.xterm');
    const changes = new MutationObserver(position);
    if (terminal) changes.observe(terminal, {subtree:true, childList:true, attributes:true});
    for (const event of ['scroll','resize','selectionchange','input']) window.addEventListener(event, position, true);
    return () => {
      observer.disconnect();
      changes.disconnect();
      for (const event of ['scroll','resize','selectionchange','input']) window.removeEventListener(event, position, true);
      el.hidePopover();
    };
  }, [to,error]);
  if (!to?.element.isConnected) return null;
  const settings = () => {
    cancel();
    if (standaloneSession) {
      void call('host.show', {surface:'workspace', at:'settings:voice'}).then(() => call('host.window', {do:'close'})).catch(fail);
    } else {
      document.querySelector<HTMLDialogElement>('#session-sheet[open]')?.dispatchEvent(new Event('cancel',{cancelable:true}));
      open({kind:'settings', at:'voice'});
    }
  };
  return createPortal(<div ref={node} class={error ? 'speech-failure' : 'listening-mark'} popover="manual"
    role={error ? 'alert' : 'status'} aria-label={error ? undefined : 'Listening'}>
    {error ? <><span>{error}</span><Key onClick={settings}>Voice settings</Key></> : <BrandMark size={12}/>}
  </div>, to.element.closest('dialog[open],.sheet[role=dialog]') ?? document.body);
}
