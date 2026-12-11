import { useEffect, useState } from 'preact/hooks';
import type { ProjectBoard } from '../client.ts';
import { Key } from '../kit/index.ts';
import { call } from '../page.ts';
import { envStore } from './environments.ts';
import { FailedRow, MenuChip, Row } from './form.tsx';

export function BoardOwner({ project, origin }: { project: string; origin: string }) {
  const [board, setBoard] = useState<ProjectBoard>();
  const [destination, choose] = useState('');
  const [pending, setPending] = useState(false);
  const [error, fail] = useState('');
  const [edits, setEdits] = useState<{request:string;conflict:string | null}[]>([]);
  const [busy, wait] = useState(false);
  const remote = envStore.hasRemoteEnvironments();
  useEffect(() => {
    let current = true;
    setBoard(undefined);
    setEdits([]);
    choose('');
    fail('');
    setPending(false);
    if (remote) void call('host.environment_project_boards', {}).then(map => {
      if (!current) return;
      const linked = map.projects.find(p => p.members.some(m => m.target === origin && m.project_id === project));
      setBoard(linked);
      if (linked) void call('host.environment_board_pending',{target:origin,project_id:project}).then(rows=>{
        if(current) setEdits(rows);
      }, e=>{if(current) fail(String(e));});
      const moving = map.transfers?.find(t => t.movement.project === linked?.project);
      if (moving) { choose(moving.movement.to); setPending(true); }
    }, e => { if (current) fail(String(e)); });
    return () => { current = false; };
  }, [origin, project, remote]);
  const transfer = async () => {
    if (!board || !destination || busy) return;
    wait(true);
    fail('');
    try {
      setBoard(await call('host.environment_board_transfer', { project:board.project, owner:destination }));
      choose('');
      setPending(false);
    } catch (e) { fail(String(e)); }
    finally { wait(false); }
  };
  if (!board) return error ? <FailedRow>{error}</FailedRow> : null;
  const options = board.members.map(m => ({value:m.target, label:envStore.environmentById(m.target)?.name ?? m.checkout}));
  const value = destination || board.owner;
  return <div class="project-settings" aria-busy={busy}>
    <Row name="Board owner">
      <MenuChip name="Board owner" value={value} label={options.find(o => o.value === value)?.label ?? ''}
        options={options} choose={id => { if (!busy && !pending) choose(id); }}/>
    </Row>
    {(pending || destination && destination !== board.owner) &&
      <Row name=""><Key disabled={busy} onClick={() => void transfer()}>{(pending ? 'Resume board transfer to ' : 'Transfer board to ') + options.find(o => o.value === destination)?.label}</Key></Row>}
    {edits.length>0 && <Row name="Pending board edits"><span class="v">{edits.length}</span></Row>}
    {edits.filter(e=>e.conflict).map(e=><FailedRow key={e.request} keys={<Key onClick={()=>void call('host.environment_board_pending',
      {target:origin,project_id:project,discard:e.request}).then(setEdits,err=>fail(String(err)))}>Discard pending edit</Key>}>{e.conflict}</FailedRow>)}
    {error && <FailedRow>{error}</FailedRow>}
  </div>;
}
