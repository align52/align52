import { Key as ActionKey } from '../kit/key.tsx';
import { useEffect, useState } from 'preact/hooks';
import { type ProjectMember } from '../client.ts';
import { Key } from '../kit/index.ts';
import { fail, records } from '../page.ts';
import { EnvironmentMark } from './environment-mark.tsx';
import { I } from '../ui.tsx';
import { BoardOwner } from './board-owner.tsx';
import { Row } from './form.tsx';
import { envStore, environmentKind } from './environments.ts';
import { decide, groupOf, keptSeparate, memberKey, projectGroups, type Checkout } from './project-members.ts';
import { pageClient, pageLive } from './target-pages.ts';

const place = (m: ProjectMember) => envStore.environmentById(m.target)?.name ?? 'Removed environment';
function MemberRow({ member }: { member: ProjectMember }) {
  const env = envStore.environmentById(member.target);
  return <Row name={<>{env && <EnvironmentMark env={env} />}<span title={place(member)}>{place(member)}</span></>} class="project-member">
    {env && <span class="member-kind">{environmentKind(env)}</span>}
    <span class="member-path" title={member.checkout} tabIndex={0}>{member.checkout}</span>
  </Row>;
}

export function ProjectEnvironments({ base, openEnvironments }: { base: Checkout; openEnvironments: () => void }) {
  const [adding, add] = useState(false), [busy, setBusy] = useState(false);
  const [origins, setOrigins] = useState(new Map<string,string>());
  const options = projectGroups().flat();
  const group = groupOf(base), members = group?.members ?? [base];
  const owner = members.find(m => m.target === group?.owner) ?? base;
  const eligible = options.filter(m => !groupOf(m) && !members.some(o => o.target === m.target) && pageLive(m.target));
  const choosing = adding && eligible.length > 0;
  const signature = JSON.stringify(options.map(m => [memberKey(m),m.checkout,pageLive(m.target),records.forTarget(m.target).generation]));
  useEffect(() => {
    if (!options.some(m => m.target !== base.target)) return;
    let current = true;
    async function read() {
      const found = new Map<string,string>();
      for (const m of options) {
        const peer = pageClient(m.target);
        if (!pageLive(m.target) || !peer?.offers('project.origin')) continue;
        const origin = await peer.call('project.origin', { id: m.project_id });
        if (!current) return;
        if (origin) found.set(memberKey(m), origin);
      }
      if (current) setOrigins(found);
    }
    void read().catch(e => { if (current) fail(e); });
    return () => { current = false; };
  }, [signature, base.target]);
  const matches = eligible.filter(m => members.some(o => origins.has(memberKey(o)) &&
    origins.get(memberKey(o)) === origins.get(memberKey(m))) && !members.some(o => keptSeparate(o,m)));
  const choose = async (m: ProjectMember, link: boolean) => {
    setBusy(true);
    try { await decide(base,m,link); add(false); } catch (e) { fail(e); } finally { setBusy(false); }
  };
  return <div class="project-environment-section">
    {group ? <BoardOwner key={[group.project,group.epoch,group.members.length].join('/')} project={base.project_id} origin={base.target}/>
      : <Row name="Board owner"><span class="v">{place(owner)}</span></Row>}
    <h3>Project environments</h3>
    {members.map(m => <MemberRow key={memberKey(m)} member={m} />)}
    <Row name=""><Key icon={!choosing && <I n="plus" />}
      onClick={() => eligible.length ? add(!choosing) : openEnvironments()}>
      {choosing ? 'Cancel' : 'Add environment to project'}
    </Key></Row>
    {(adding ? eligible : matches).map(m => <div key={memberKey(m)} class="project-candidate">
      <h3>{matches.includes(m) ? 'Matching repository' : m.name}</h3>
      <MemberRow member={m} />
      {matches.includes(m) && <Row name="Same Git origin"><span class="member-path" title={origins.get(memberKey(m))}>{origins.get(memberKey(m))}</span></Row>}
      <Row name="" class="membership-actions">
        <Key rank="primary" disabled={busy || !pageLive(base.target)} onClick={() => choose(m,true)}>{'Add ' + place(m) + ' to ' + base.name}</Key>
        {matches.includes(m) && <ActionKey rank="quiet" type="button" class="rt-quiet" disabled={busy || !pageLive(base.target)} onClick={() => choose(m,false)}>Keep projects separate</ActionKey>}
      </Row>
    </div>)}
  </div>;
}
