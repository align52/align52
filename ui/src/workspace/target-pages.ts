// Independent page-role links. The active deck consumes the primary pair, the tree
// also reads each background subscription. Only complete snapshots enable actions.
import type { Collection } from '../../../core/proto/protocol.ts';
import { Client, Records, LOCAL_TARGET, TargetLinks, type EnvironmentBack } from '../client.ts';
import { connectionTarget, client, records, redraw, usePrimary, fail } from '../page.ts';
import { tauriBridge } from '../bridge.ts';
import { watchMembership } from './project-members.ts';
import { envStore } from './environments.ts';

export const collections: Collection[] = ['glance', 'thoughts', 'projects', 'cards', 'looks', 'sessions',
  'terminals', 'questions', 'results', 'layouts', 'prefs', 'agents', 'dictations', 'previews'];
const links = new TargetLinks(client.bridge);
const generations = new Map<string, number>();
const ready = new Set<string>();
let renewal: Client | undefined;
let primaryStarted = false;
let laptopSnapshot = Promise.resolve();
export const laptopSettingsReady = () => laptopSnapshot;
let resetWorkspace = () => {};
const targetReadyListeners = new Set<(target: string) => void>();
export function onTargetReady(fn: (target: string) => void) {
  targetReadyListeners.add(fn);
  return () => targetReadyListeners.delete(fn);
}

export const pageClient = (target: string) => target === connectionTarget() ? client : links.get(target);
export const pageLive = (target: string) => !envStore.isTargetOffline(target) && !envStore.isTargetReconnecting(target) &&
  (target === LOCAL_TARGET && connectionTarget() === target || ready.has(target));

export function primaryReady(reset: () => void) {
  primaryStarted = true;
  resetWorkspace = reset;
  ready.add(connectionTarget());
  if (client.bridge.route) generations.set(connectionTarget(), client.bridge.route.generation);
  subscribeSaved();
}
export function subscribeSaved() {
  if (!primaryStarted) return;
  watchMembership();
  if (connectionTarget() !== LOCAL_TARGET) subscribe({ target: LOCAL_TARGET, generation: 0 });
  for (const e of envStore.environments) {
    if (e.state === 'online' && e.generation !== undefined) subscribe({ target: e.id, generation: e.generation });
  }
}

export function forgetPage(target: string) {
  lostPage(target, generations.get(target) ?? 0);
  records.dropTarget(target);
}
export function lostPage(target: string, generation: number) {
  if (generation < (generations.get(target) ?? -1)) return;
  generations.set(target, generation);
  ready.delete(target);
  links.lost(target, generation);
  if (renewal?.bridge.route?.target === target && renewal.bridge.route.generation <= generation) {
    renewal.disconnect();
    renewal = undefined;
  }
  if (client.bridge.route?.target === target && client.bridge.route.generation <= generation) client.disconnect();
  redraw();
}
function disconnected(target: string, generation: number) {
  if (generation < (generations.get(target) ?? -1)) return;
  lostPage(target, generation);
  envStore.onLost({ target, generation, code: 'disconnected' });
}
client.bridge.onDisconnect = disconnected;

export function subscribe(route: EnvironmentBack) {
  const { target, generation } = route;
  if (!primaryStarted || generation <= (generations.get(target) ?? -1)) return;
  if (ready.has(target) && target !== LOCAL_TARGET) envStore.onLost({target,generation,code:'disconnected'});
  generations.set(target, generation);
  ready.delete(target);
  const primary = target === connectionTarget();
  if (primary) {
    renewal?.disconnect();
    client.disconnect();
  }
  const peer = primary ? new Client(tauriBridge(route), true) : links.attach(target, generation);
  if (!peer) return;
  if (primary) {
    peer.bridge.onDisconnect = disconnected;
    renewal = peer;
  }
  // Start waiting for the welcome before asking the host to open the link.
  const snapshot = peer.sub(collections, new Records()).then(() => {
    if (generation !== generations.get(target) || peer !== (primary ? renewal : links.get(target))) return;
    if (primary) {
      resetWorkspace();
      usePrimary(peer);
      renewal = undefined;
    }
    ready.add(target);
    peer.publishTo(target, records);
    if (target !== LOCAL_TARGET) envStore.onBack(route);
    for (const listener of targetReadyListeners) listener(target);
    redraw();
  }, error => {
    if (generation !== generations.get(target) || peer !== (primary ? renewal : links.get(target))) return;
    disconnected(target, generation);
    if (String(error).includes('version')) fail(error);
  });
  if (target === LOCAL_TARGET) laptopSnapshot = snapshot;
  if (!primary) void links.bridge.openTarget!(target, generation).catch(() => disconnected(target, generation));
}
