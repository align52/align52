// Design §12. Each page-role connection has its own decoder and outbound frame batch.
import { Channel, invoke } from '@tauri-apps/api/core';
import { MAX_DATA_FRAME, MAX_FRAME, type FetchPage, type PageContent, type PageDelivery, type PageTransfer } from '../../core/proto/protocol.ts';
import { LOCAL_TARGET, type Client, type Bridge } from './client.ts';

type Route = { target: string; generation: number };
/** Bytes, small ones as base64 text (host/src/main.rs WindowFrames), or whose connection the bytes are. */
type Chunk = ArrayBuffer | string | (Route & { connection: number });
type Frame = string | Uint8Array;
type Sink = { data: (bytes: Uint8Array) => void; close: (done: boolean) => void };
type Start = (delivery: PageDelivery, remove: () => void) => Sink;
const readers = new Map<number, Start>();
let nextReader = 0;
const credit = 4 * (65536 - 9);

/** A reader belongs to the client making the call. The send hook moves it
 * into that connection's call table before any reply or data can arrive. */
export async function pageBytes(client: Client, args: FetchPage, companions: string[], signal?: AbortSignal) {
  signal?.throwIfAborted();
  const ticket = ++nextReader;
  const transfer: PageTransfer = {credit, companions};
  let body: Promise<Uint8Array[] | undefined> | undefined;
  readers.set(ticket, ({s, lengths}, remove) => {
    let finish!: (ok: boolean) => void;
    const complete = new Promise<boolean>(resolve => { finish = resolve; });
    const files: Uint8Array[] = [];
    let left = 0, index = 0, offset = 0, owed = 0;
    body = complete.then(ok => ok ? files : undefined);
    const close = (done: boolean) => {
      remove();
      signal?.removeEventListener('abort', cancel);
      finish(done && left === 0);
    };
    const cancel = () => {
      close(false);
      client.control({t:'close', s});
    };
    const sink = {
      close,
      data(bytes: Uint8Array) {
        if (bytes.length > left) return cancel();
        left -= bytes.length;
        let at = 0;
        while (at < bytes.length) {
          const file = files[index]!;
          const n = Math.min(file.length - offset, bytes.length - at);
          file.set(bytes.subarray(at, at + n), offset);
          at += n;
          offset += n;
          if (offset === file.length) { index++; offset = 0; }
        }
        owed += bytes.length;
        if (left && owed >= credit / 2) {
          client.control({t:'credit', s, n: owed});
          owed = 0;
        }
      },
    };
    if (signal?.aborted || !Array.isArray(lengths) || lengths.length !== 1 + companions.length ||
        lengths.some(n => !Number.isSafeInteger(n) || n < 0) ||
        !Number.isSafeInteger(left = lengths.reduce((a,b) => a+b, 0)) ||
        (client.bridge.remote && left > 512 * 1024 * 1024)) cancel();
    else {
      try {
        for (const n of lengths) files.push(new Uint8Array(n));
        signal?.addEventListener('abort', cancel, {once:true});
      } catch { cancel(); }
    }
    return sink;
  });
  try {
    const request = {...args, ticket, transfer};
    const part: PageContent = await client.call('pages.content', request);
    const cache = new Map<string, Uint8Array>();
    if (!body) {
      // Gallery fixtures answer with one inline file.
      if (part.next != null || 'transfer' in part) throw Error('Incomplete page.');
      return {part, bytes: Uint8Array.from(part.bytes), cache};
    }
    const files = await body;
    if (!files) throw signal?.reason ?? Error('The page changed. Read it again.');
    companions.forEach((name, i) => cache.set(name, files[i+1]!));
    return {part, bytes: files[0]!, cache};
  } finally { readers.delete(ticket); }
}

const decode = (Uint8Array as { fromBase64?: (text: string) => Uint8Array }).fromBase64;
export function bytesOf(chunk: ArrayBuffer | string): Uint8Array {
  if (typeof chunk !== 'string') return new Uint8Array(chunk);
  if (decode) return decode.call(Uint8Array, chunk);
  const text = atob(chunk), bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
  return bytes;
}

/** Only a split control or terminal payload needs reassembly. Streamed page
 * fragments are views straight into the incoming packet, even across headers. */
export function frameReader(dispatch: (frame: Frame) => void, streams: Map<number, Sink>) {
  const decoder = new TextDecoder(), header = new Uint8Array(9), view = new DataView(header.buffer);
  let have = 0, need = 5, remaining = 0, used = 0;
  let payload: Uint8Array | undefined;
  let sink: Sink | undefined;
  return (bytes: Uint8Array) => {
    let at = 0;
    while (at < bytes.length) {
      if (have < need) {
        const n = Math.min(need - have, bytes.length - at);
        header.set(bytes.subarray(at, at + n), have);
        have += n;
        at += n;
        if (have !== need) return;
        if (need === 5) {
          const len = view.getUint32(0, true);
          if (!len || len > MAX_FRAME || header[4]! > 1 || (header[4] && (len < 5 || len > MAX_DATA_FRAME)))
            throw Error('Invalid frame header.');
          remaining = len - 1;
          if (header[4]) { need = 9; continue; }
        } else {
          sink = streams.get(view.getUint32(5, true));
          remaining -= 4;
        }
      }
      const n = Math.min(remaining, bytes.length - at);
      const input = bytes.subarray(at, at + n);
      if (sink) {
        if (streams.get(view.getUint32(5, true)) === sink) sink.data(input);
      } else if (need === 9 && !payload && n === remaining && at >= 9) {
        payload = bytes.subarray(at - 4, at + n);
      } else if (need === 9 || n < remaining || payload) {
        if (!payload) {
          used = need - 5;
          payload = new Uint8Array(remaining + used);
          if (used) payload.set(header.subarray(5));
        }
        payload.set(input, used);
        used += n;
      }
      at += n;
      remaining -= n;
      if (remaining) return;
      if (!sink) dispatch(need === 9 ? payload! : decoder.decode(payload ?? input));
      payload = undefined;
      sink = undefined;
      have = 0;
      need = 5;
    }
  };
}

export function tauriBridge(renew?: Route): Bridge {
  const encoder = new TextEncoder();
  const pending = new Map<string, Start>();
  const release = (secondary?: Route) => {
    const prefix = secondary ? [secondary.target, secondary.generation, ''].join('/') : '';
    for (const key of pending.keys()) {
      if (secondary ? key.startsWith(prefix) : !key.includes('/')) pending.delete(key);
    }
  };
  const callKey = (id: number, secondary?: Route) => secondary ? [secondary.target, secondary.generation, id].join('/') : String(id);
  const outgoing = new Map<string, Uint8Array[]>();
  const hostCalls = new Set<number>();
  let route: Route | undefined = renew;

  function send(frame: Frame, address?: Route, secondary = false) {
    if (typeof frame === 'string' && frame.includes('"pages.content"')) {
      const call = JSON.parse(frame);
      const start = call.name === 'pages.content' && readers.get(call.args.ticket);
      if (start) {
        pending.set(callKey(call.id, secondary ? address : undefined), start);
        readers.delete(call.args.ticket);
        delete call.args.ticket;
        frame = JSON.stringify(call);
      }
    }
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
          pending.delete(callKey((reply as {id:number}).id, secondary ? address : undefined));
          const frame = JSON.stringify(reply);
          if (secondary && address) bridge.onTargetFrame?.(address.target, address.generation, frame);
          else bridge.onframe(frame);
        }
      }, () => {
        release(secondary ? address : undefined);
        if (address) bridge.onDisconnect?.(address.target, address.generation);
      });
    });
  }

  function channel(expected?: Route) {
    const frames = new Channel<Chunk>();
    const streams = new Map<number, Sink>();
    let connection: number | undefined, sequence = 0;
    const receive = frameReader(frame => {
      if (typeof frame === 'string' && (pending.size || streams.size || hostCalls.size)) {
        const c = JSON.parse(frame);
        if (c.t === 'reply') {
          if (!expected && route && hostCalls.has(c.id)) return;
          const key = callKey(c.id, expected);
          const start = pending.get(key);
          pending.delete(key);
          const transfer = c.ok?.transfer;
          if (start && transfer) {
            const s = transfer.s;
            if (!Number.isInteger(s) || s <= 0 || s > 0xffffffff || streams.has(s)) throw Error('Invalid page stream.');
            let active = true;
            const sink = start(transfer, () => { active = false; streams.delete(s); });
            if (active) streams.set(s, sink);
          }
        } else if (c.t === 'close' && streams.has(c.s)) {
          streams.get(c.s)!.close(c.why === 'done');
          return;
        }
      }
      if (expected) bridge.onTargetFrame?.(expected.target, expected.generation, frame);
      else bridge.onframe(frame);
    }, streams);
    frames.onmessage = chunk => {
      if (typeof chunk === 'object' && 'target' in chunk) {
        const scope = expected ?? route;
        if (scope && (scope.target !== chunk.target || scope.generation !== chunk.generation)) return;
        if (!expected) route = { target: chunk.target, generation: chunk.generation };
        connection = chunk.connection;
        return;
      }
      const lost = expected ?? route;
      const bytes = bytesOf(chunk);
      if (!bytes.length) {
        release(expected);
        for (const sink of streams.values()) sink.close(false);
        if (lost) bridge.onDisconnect?.(lost.target, lost.generation);
        else setTimeout(() => location.reload(), 1000);
        return;
      }
      if (lost && connection === undefined) return;
      let valid = true;
      sequence++;
      try { receive(bytes); }
      catch (error) {
        for (const sink of streams.values()) sink.close(false);
        valid = false;
        if (!lost) throw error;
      } finally {
        if (connection !== undefined && (!valid || sequence % 8 === 0))
          void invoke('bridge_received', {connection, sequence, valid, secondary: expected?.target});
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
