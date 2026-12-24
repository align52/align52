import { listen } from '@tauri-apps/api/event';
import { LOCAL_TARGET, targetOf, type ProjectMember, type ProjectMembership, recordKey } from '../client.ts';
import { call, core, records, redraw, fail } from '../page.ts';
import { envStore } from './environments.ts';
import { projectOrder } from './project-order.ts';

export const memberKey = (m: ProjectMember) => recordKey(m.target, m.project_id);
export type Checkout = ProjectMember & { name: string };
export const memberOf = (target: string, p: { id: string; folder: string; name: string }): Checkout =>
  ({ target, project_id: p.id, checkout: p.folder, name: p.name });
/** Stable key for a project group in the saved personal sidebar order. */
export function groupOrderKey(members: readonly Checkout[]): string {
  const first = members[0]!;
  return groupOf(first)?.project ?? (first.target === LOCAL_TARGET ? first.project_id : memberKey(first));
}
export function groupOrderAliases(members: readonly Checkout[]): string[] {
  const out: string[] = [];
  for (const m of members) {
    if (m.target === LOCAL_TARGET) out.push(m.project_id);
    out.push(memberKey(m));
  }
  return out;
}
/** Canonical order key and previous keys for a single folder project on `target`, matching `projectGroups()` so
 *  `workspaces()` and `projectGroups()` never write conflicting keys to `projectOrder`. */
export function workspaceOrderItem(target: string, p: { id: string; folder: string; name: string }) {
  const member = memberOf(target, p);
  const linked = groupOf(member);
  const key = linked?.project ?? (target === LOCAL_TARGET ? p.id : memberKey(member));
  const previousKeys = linked
    ? linked.members.flatMap((m) => (m.target === LOCAL_TARGET ? [m.project_id, memberKey(m)] : [memberKey(m)]))
    : (target === LOCAL_TARGET ? [memberKey(member)] : [p.id]);
  return { key, name: p.name, previousKeys };
}
export const membership: ProjectMembership = { v: 1, projects: [] };
let version = 0;
async function refresh() {
  const request = ++version;
  const map = await call('host.environment_projects', {});
  if (map?.v === 1 && request === version) { Object.assign(membership, map); redraw(); }
}
let watching = false;
export function watchMembership() {
  if (watching) return; // A project may link two folders on this computer alone.
  watching = true;
  void listen('project_environments_changed', () => void refresh().catch(fail)).then(refresh).catch(fail);
}

export function projectGroups() {
  const rows = records.allRecords('projects')
    .filter(({target, row}) => !envStore.isSandboxTarget(target) && row.open && row.kind === 'folder')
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
  const entries = [...groups.values()].map((members) => ({
    key: groupOrderKey(members),
    name: members[0]!.name,
    previousKeys: groupOrderAliases(members),
    members,
  }));
  return projectOrder.arrange(entries, core.in).map((entry) => entry.members);
}
export const groupOf = (member: ProjectMember) => membership.projects.find(g => g.members.some(m => memberKey(m) === memberKey(member)));

/** A linked checkout and its owner can even have the same ID on different services. */
export function projectOwner(project: string) {
  const row = records.projects.get(project);
  const target = targetOf(row);
  const group = groupOf({ target, project_id: project, checkout: row?.folder ?? '' });
  return group ? { target: group.owner, project_id: group.owner_project_id } : { target, project_id: project };
}
