import { useEffect, useState } from 'preact/hooks';
import type { BoardPage } from '../../../core/proto/protocol.ts';
import { LOCAL_TARGET } from '../client.ts';
import { fail } from '../page.ts';
import { pageClient } from '../workspace/target-pages.ts';
import { I } from '../ui.tsx';

// All viewers of this generation in this window and other windows of this device
// share the acknowledgement. The laptop core owns the durable record.
const updates = new EventTarget();
const channel = new BroadcastChannel('align52-page-runs');
channel.onmessage = event => {
  if (typeof event.data === 'string') updates.dispatchEvent(new Event(event.data));
};

export function useRunReceipt(page?: BoardPage) {
  const local = pageClient(LOCAL_TARGET);
  const generation = page?.run_reason ? page.generation ?? page.version : undefined;
  const [unseen, setUnseen] = useState('');
  useEffect(() => {
    if (!local?.offers('device.page_run') || !generation) return;
    let active = true;
    const seen = () => { active = false; setUnseen(''); };
    updates.addEventListener(generation, seen);
    void local.call('device.page_run', {generation, record:false}).then(
      recorded => { if (active) setUnseen(recorded ? '' : generation); }, fail);
    return () => { active = false; updates.removeEventListener(generation,seen); };
  },[generation,local]);
  const acknowledge = () => {
    if (!local?.offers('device.page_run') || !generation) return;
    void local.call('device.page_run', {generation,record:true}).then(() => {
      updates.dispatchEvent(new Event(generation));
      channel.postMessage(generation);
    },fail);
  };
  return {reason: page?.run_reason ?? undefined, pending: !!generation && generation === unseen, acknowledge};
}

export function RunMark({page}: {page:BoardPage}) {
  const {pending,reason} = useRunReceipt(page);
  return <span class="run-mark" data-asks-run={pending || undefined} title={reason ?? 'Runnable page'} aria-label="Runnable page"><I n="play"/></span>;
}
