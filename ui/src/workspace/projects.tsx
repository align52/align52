import { useState } from 'preact/hooks';
import type { ProjectPatch } from '../../../core/proto/protocol.ts';
import { fail, records } from '../page.ts';
import { I } from '../ui.tsx';
import { EnvironmentMark } from './environment-mark.tsx';
import { groupOf, memberKey, projectGroups, type Checkout } from './project-members.ts';
import { pageClient, pageLive } from './target-pages.ts';
import { ProjectEnvironments } from './project-environments.tsx';
import { envStore } from './environments.ts';
import { ui } from './model.ts';
import { Choice, Row } from './form.tsx';
import { ProjectSettings, useProjectOptions } from './project-settings.tsx';
import { SandboxProjectSettings } from './sandbox-settings.tsx';

function ProjectRow({ group, opened, toggle, addEnvironment }: {
  group: Checkout[]; opened: boolean; toggle: () => void; addEnvironment: () => void;
}) {
  const [checkout, choose] = useState('');
  const base = group.find(m => memberKey(m) === checkout) ?? group[0]!;
  return <CheckoutRow key={memberKey(base)} {...{base, group, opened, toggle, addEnvironment, choose}} />;
}

function CheckoutRow({ base, group, opened, toggle, addEnvironment, choose }: {
  base: Checkout; group: Checkout[]; opened: boolean; toggle: () => void;
  addEnvironment: () => void; choose: (key: string) => void;
}) {
  const live = pageLive(base.target);
  const p = records.forTarget(base.target).projects.get(base.project_id)!;
  const state = useProjectOptions(p.id, base.target, live);
  const options = state.options;
  const level = options ? options.board_level ?? (options.agents_md ? 'mention' : 'off') : '';
  const members = groupOf(base)?.members ?? group;
  const change = (patch: Partial<ProjectPatch>) =>
    void pageClient(base.target)?.call('put', { c: 'projects', id: p.id, patch }).catch(fail);
  return <section class="project-entry">
    <button type="button" class="project-columns project-summary" aria-label={p.name + ' settings'} aria-expanded={opened} onClick={toggle}>
      <b title={p.name}>{p.name}</b><span class="mono" title={p.folder}>{p.folder}</span>
      <span class="board-level">{level}</span>
      <span class="project-marks" title={members.map(m => envStore.environmentById(m.target)?.name ?? m.checkout).join(', ')}>{members.map(m => {
        const env = envStore.environmentById(m.target);
        return env && <EnvironmentMark key={memberKey(m)} env={env} />;
      })}</span>
      <span class="mono" title={p.sandbox_image ?? undefined}>{p.git ? p.sandbox_image || 'Not set' : ''}</span><I n="chev" />
    </button>
    {opened && <div class="project-content" key={memberKey(base)}>
      <ProjectSettings project={p.id} state={state}>
        {live && p.git && <Row name="Agent working folder">
          <Choice name={p.name + ' working folder'} value={p.isolate}
            all={[[ 'busy', 'A copy when busy' ], [ 'always', 'Always a copy' ], [ 'never', 'In this folder' ]]}
            set={isolate => change({ isolate })} />
        </Row>}
        <Row name="Other names">
          <input disabled={!live} class="text" aria-label={p.name + ' other names'} defaultValue={p.aliases.join(', ')}
            onBlur={e => {
              const aliases = e.currentTarget.value.split(',').map(word => word.trim()).filter(Boolean);
              if (aliases.join(', ') !== p.aliases.join(', ')) change({ aliases });
            }}/>
        </Row>
      </ProjectSettings>
      {group.length > 1 && <Row name="Project checkout">
        <Choice name="Project checkout" value={memberKey(base)}
          all={group.map(m => [memberKey(m), envStore.environmentById(m.target)?.name ?? m.checkout])} set={choose} />
      </Row>}
      <ProjectEnvironments base={base} openEnvironments={addEnvironment} />
      {p.git && <SandboxProjectSettings project={p} target={base.target} live={live} />}
    </div>}
  </section>;
}

export function ProjectsPane({ addEnvironment }: { addEnvironment: () => void }) {
  const groups = projectGroups();
  const id = (group: Checkout[]) => groupOf(group[0]!)?.project ?? memberKey(group[0]!);
  const [opened, open] = useState<string | null>(() => {
    const current = groups.find(g => g.some(m => m.target === records.activeTarget && m.project_id === ui.view));
    return current ? memberKey(current[0]!) : null;
  });
  if (!groups.length) return <Row name="Projects"><span class="v">No open projects</span></Row>;
  return <>
    <div class="project-columns column-head" aria-hidden="true">
      <span>Project</span><span>Folder</span><span>Board</span><span>Environments</span><span>Sandbox image</span>
    </div>
    {groups.map(group => <ProjectRow key={id(group)} group={group} opened={group.some(m => memberKey(m) === opened)}
      toggle={() => open(group.some(m => memberKey(m) === opened) ? null : memberKey(group[0]!))} addEnvironment={addEnvironment} />)}
  </>;
}
