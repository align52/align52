// Design §12. Each page-role connection has its own decoder and outbound frame batch.
import { Channel, invoke } from '@tauri-apps/api/core';
import { LOCAL_TARGET, type Bridge } from './client.ts';

type Route = { target: string; generation: number };
type Chunk = ArrayBuffer | (Route & { connection: number; sequence: number; bytes: number[] });
type Frame = string | Uint8Array;

export function tauriBridge(renew?: Route): Bridge {
  const encoder = new TextEncoder(), decoder = new TextDecoder();
  const outgoing = new Map<string, Uint8Array[]>();
  const hostCalls = new Set<number>();
  let route: Route | undefined = renew;

  function send(frame: Frame, address?: Route, secondary = false) {
    const payload = typeof frame === 'string' ? encoder.encode(frame) : frame;
    const out = new Uint8Array(5 + payload.length);
    new DataView(out.buffer).setUint32(0, payload.length + 1, true);
    out[4] = typeof frame === 'string' ? 0 : 1;
    out.set(payload, 5);
    const key = address ? [address.target, address.generation, secondary].join('/') : '';
    const queued = outgoing.get(key);
    if (queued) { queued.push(out); return; }
    const batch = [out];
    outgoing.set(key, batch);
    queueMicrotask(() => {
      outgoing.delete(key);
      const all = new Uint8Array(batch.reduce((n, f) => n + f.length, 0));
      batch.reduce((at, f) => (all.set(f, at), at + f.length), 0);
      void invoke<unknown[] | null>('bridge_send', all, address ? { headers: {
        'x-align52-target': address.target, 'x-align52-generation': String(address.generation),
        ...(secondary ? { 'x-align52-secondary': '1' } : {}),
      } } : undefined).then(replies => {
        for (const reply of replies ?? []) {
          const frame = JSON.stringify(reply);
          if (secondary && address) bridge.onTargetFrame?.(address.target, address.generation, frame);
          else bridge.onframe(frame);
        }
      }, () => address && bridge.onDisconnect?.(address.target, address.generation));
    });
  }

  function channel(expected?: Route) {
    let held = new Uint8Array(0);
    const frames = new Channel<Chunk>();
    frames.onmessage = chunk => {
      const tagged = 'target' in chunk;
      if (tagged) {
        const scope = expected ?? route;
        if (scope && (scope.target !== chunk.target || scope.generation !== chunk.generation)) return;
        if (!expected) route = { target: chunk.target, generation: chunk.generation };
      }
      const bytes = new Uint8Array(tagged ? chunk.bytes : chunk);
      if (!bytes.length) {
        const lost = expected ?? route;
        if (lost) bridge.onDisconnect?.(lost.target, lost.generation);
        else setTimeout(() => location.reload(), 1000);
        return;
      }
      if (expected && !tagged) return;
      let valid = true;
      try {
        const all = held.length ? new Uint8Array(held.length + bytes.length) : bytes;
        if (held.length) { all.set(held); all.set(bytes, held.length); }
        let at = 0;
        while (all.length - at >= 5) {
          const len = new DataView(all.buffer, all.byteOffset + at, 4).getUint32(0, true);
          if (all.length - at < 4 + len) break;
          const payload = all.subarray(at + 5, at + 4 + len);
          const frame = all[at + 4] === 0 ? decoder.decode(payload) : payload;
          at += 4 + len;
          if (expected) bridge.onTargetFrame?.(expected.target, expected.generation, frame);
          else {
            if (route && hostCalls.size && typeof frame === 'string') {
              const c = JSON.parse(frame);
              if (c.t === 'reply' && hostCalls.has(c.id)) continue;
            }
            bridge.onframe(frame);
          }
        }
        held = all.slice(at);
      } catch (error) {
        if (!tagged) throw error;
        valid = false;
      } finally {
        if (tagged) void invoke('bridge_received', { connection: chunk.connection, sequence: chunk.sequence, valid, secondary: expected?.target });
      }
    };
    return frames;
  }
  const bridge: Bridge = {
    get route() { return route; },
    get remote() { return !!route && route.target !== LOCAL_TARGET; },
    invalidFrame: () => { throw Error("The environment sent an invalid frame."); },
    send: frame => send(frame, route),
    sendTo: (target, generation, frame) => send(frame, { target, generation }, true),
    openTarget: (target, generation) => invoke('bridge_open', { target, generation, secondary: true, frames: channel({ target, generation }) }),
    host(frame) {
      const id: number = JSON.parse(frame).id;
      hostCalls.add(id);
      void invoke<string>('bridge_host', { frame }).then(reply => {
        hostCalls.delete(id); bridge.onframe(reply);
      }, error => {
        hostCalls.delete(id);
        bridge.onframe(JSON.stringify({ t: 'reply', id, err: { code: 'failed', message: String(error) } }));
      });
    },
    onframe: () => {},
  };
  if (!renew) window.addEventListener('online', () => void invoke('bridge_host', {
    frame: JSON.stringify({ t: 'call', id: 0, name: 'host.environment_wake', args: {} }),
  }));
  // Install the client receiver before a fast transport can deliver its welcome.
  queueMicrotask(() => void invoke('bridge_open', { ...renew, frames: channel() }).catch(() => {
    if (renew) bridge.onDisconnect?.(renew.target, renew.generation);
    else setTimeout(() => location.reload(), 1000);
  }));
  return bridge;
}
