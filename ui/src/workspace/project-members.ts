import { listen } from '@tauri-apps/api/event';
import { type ProjectMember, type ProjectMembership, recordKey } from '../client.ts';
import { call, records, redraw, fail } from '../page.ts';
import { envStore } from './environments.ts';
import { pageLive } from './target-pages.ts';

export const memberKey = (m: ProjectMember) => recordKey(m.target, m.project_id);
export type Checkout = ProjectMember & { name: string };
export const memberOf = (target: string, p: { id: string; folder: string; name: string }): Checkout =>
  ({ target, project_id: p.id, checkout: p.folder, name: p.name });
export const membership: ProjectMembership = { v: 1, projects: [], separate: [] };
let version = 0;
async function refresh() {
  const request = ++version;
  const map = await call('host.environment_projects', {});
  if (map?.v === 1 && request === version) { Object.assign(membership, map); redraw(); }
}
let watching = false;
export function watchMembership() {
  if (watching || !envStore.hasRemoteEnvironments()) return;
  watching = true;
  void listen('project_environments_changed', () => void refresh().catch(fail)).then(refresh).catch(fail);
}

export function projectGroups() {
  const rows = records.allRecords('projects').filter(({row}) => row.open && row.kind === 'folder')
    .map(({target, row}) => memberOf(target, row));
  const groups = new Map<string, Checkout[]>();
  for (const row of rows) {
    const linked = groupOf(row);
    const key = linked?.project ?? memberKey(row);
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }
  for (const group of groups.values()) {
    const owner = groupOf(group[0]!)?.owner;
    group.sort((a,b) => Number(b.target === owner) - Number(a.target === owner));
  }
  return [...groups.values()].sort((a,b) => a[0]!.name.localeCompare(b[0]!.name) || memberKey(a[0]!).localeCompare(memberKey(b[0]!)));
}
export const groupOf = (member: ProjectMember) => membership.projects.find(g => g.members.some(m => memberKey(m) === memberKey(member)));
export const keptSeparate = (a: ProjectMember, b: ProjectMember) => membership.separate.some(pair =>
  pair.some(m => memberKey(m) === memberKey(a)) && pair.some(m => memberKey(m) === memberKey(b)));
export async function decide(base: ProjectMember, other: ProjectMember, link: boolean) {
  if (![base, other].every(m => pageLive(m.target))) throw Error('Connect both project environments first.');
  const member = ({target, project_id, checkout}: ProjectMember) => ({target, project_id, checkout});
  const saved = await call('host.environment_project_decide', { members: [member(base), member(other)], link });
  ++version;
  Object.assign(membership, saved);
  redraw();
  await refresh();
}
