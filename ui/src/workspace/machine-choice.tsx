import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { Key } from '../kit/key.tsx';
import { Failed } from '../signs/index.tsx';
import { envStore, removalUnknownLines, removingLine, rolloutErrorMessage } from './environments.ts';
import { connectEnvironment } from './environments-live.ts';
import type { Machine } from './places.ts';
import { SignInPane } from './remote-pane.tsx';
import { connecting, connectionRequests } from './session-updates.ts';

export type OfferedMachine = Pick<Machine,'id'|'name'|'live'|'state'>;

// A mounted choice owns one automatic try. Opening another picker joins
// the same attempt, including the time before the host returns its id.
export function useMachineChoice(machine:OfferedMachine, offer = true) {
  const {id, name} = machine;
  const tried = useRef<string | undefined>(undefined);
  const [, refresh] = useState(0);
  const env = envStore.environmentById(id);
  const pending = envStore.connecting(id) || env?.state === 'connecting';
  const start = offer && tried.current !== id && envStore.canOfferConnection(id);
  const connect = (asked:boolean) => {
    tried.current = id;
    void connectEnvironment(id, {background:true, asked}).catch(() => {
      // The store keeps the refusal for every visible copy of this row.
    });
  };
  useLayoutEffect(() => {
    const change = (target:string) => { if (target === id) refresh(n => n+1); };
    const stop = connecting.listen(change);
    const stopRequest = connectionRequests.listen(change);
    return () => { stop(); stopRequest(); };
  },[id]);
  useLayoutEffect(() => {
    if (!offer) return;
    // Another visible copy can start between our render and this effect.
    if (pending || envStore.connecting(id)) tried.current = id;
    else if (start && envStore.canOfferConnection(id)) connect(false);
  },[id, offer, start, pending]);
  const prompt = envStore.prompts.get(id);
  const rollout = envStore.rollouts.get(id);
  const removing = env?.removal === 'removing';
  const busy = start || pending || env?.state === 'online' && !machine.live && !env.removal;
  const reason = removing ? removingLine(name) : busy || machine.live ? undefined :
    envStore.refusals.get(id) || (rollout?.phase === 'failed' ? rolloutErrorMessage(name,rollout.code) :
      env?.removal === 'unknown' ? removalUnknownLines(name)[0] : undefined);
  const label = removing ? 'Removing Align52' : prompt ? 'Sign in' :
    busy ? envStore.isTargetReconnecting(id) ? 'Reconnecting' : 'Connecting' :
    reason ? 'Offline' : machine.state;
  const action = prompt && !removing ? <SignInPane key={prompt.prompt} prompt={prompt} inline/> :
    reason ? <div class="machine-reason">
      {removing ? <span role="status">{reason}</span> : <Failed>{reason}</Failed>}
      {!removing && <Key onClick={() => connect(true)}>{'Connect to ' + name}</Key>}
    </div> : null;
  return {label,action};
}

export function MachineAnswer({machine, offer}: {machine:OfferedMachine; offer?:boolean}) {
  return useMachineChoice(machine, offer).action;
}
