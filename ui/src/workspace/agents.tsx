import { RowSurface } from '../kit/rows.tsx';
import { isSupportedAgent } from '../pages/person/give.ts';
import { Usage, useUsage } from './usage.tsx';
import { Failed, Loading, Refused } from '../signs/index.tsx';
// Settings › Agents: the agents this Mac has, however many. First, which of those that can run now starts new tasks,
// and which agent fills each role. Then the installed agents, each one row: its mark, its name, its start command as
// an inline monospace field (the agent's default program in the quiet tone when unset), its version in the quiet tone,
// and the fold arrow that opens Usage, Account and Questions (only rows with a value are shown). The ones that are not
// installed are folded into one line at the end, without a start command field, when their programs are missing.
//
// No agent's program runs as the app starts. Opening this section has the core ask those it has not asked in its
// life whether they are signed in, as giving an agent its first thought does (calls.rs `look`); "Check now" asks
// every one.
import { useEffect, useRef, useState } from 'preact/hooks';
import type { AgentHealth } from '../../../core/proto/protocol.ts';
import { HERE } from '../system.ts';
import { Glyph, I, ago } from '../ui.tsx';
import { agentState } from '../way.ts';
import { MenuChip, Choice, Row, Switch, setPref, taking } from './form.tsx';
import { LOOSE, agent, call, dismiss, newTerminal, pref, records, redraw, runs, sentence } from './model.ts';

/** What is typed into a terminal to sign an agent in. */
const signIn: Record<string, string> = { claude: 'claude', codex: 'codex login', agy: 'agy', pi: 'pi', opencode: 'opencode auth login' };
/** Signs in to an agent in a terminal of its own, where its row's Sign in goes; an agent with no sign-in of that kind has none. */
export const canSignIn = (a: AgentHealth) => !!signIn[a.id];
export const signInTo = (a: AgentHealth) => (dismiss(), newTerminal(LOOSE, { title: `Sign in to ${a.name}`, type: signIn[a.id] }));

const up = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

const looking = { on: false, error: false };
function look(again = false) {
  if (looking.on) return;
  looking.on = true; looking.error = false;
  call('agents.detect', { unchecked: !again }).catch(() => { looking.error = true; }).then(() => ((looking.on = false), redraw()));
  redraw();
}

/** How the person starts one of Align52's agents their own way (`agent_commands`): empty where Align52 starts it its own
 *  way. It applies to the starts the core makes itself; what is typed in a shell, Sign in's too, is the shell's. */
const commandOf = (id: string) => pref('agent_commands').find((c) => c.agent === id)?.command ?? '';
/** Writes the command of `a` as typed, or none for an empty field: the core's sentence for one it refuses, else none. Its
 *  length is counted in bytes, as the core counts it. */
function keepCommand(a: AgentHealth, typed: string): Promise<string> {
  const command = typed.trim(), rest = pref('agent_commands').filter((c) => c.agent !== a.id);
  if (new TextEncoder().encode(command).length > 2000) return Promise.resolve(sentence(`The command of ${a.name} is too long, or not one line`));
  return call('put', { c: 'prefs', id: 'agent_commands', patch: command ? [...rest, { agent: a.id, command }] : rest })
    .then(() => '', (e: Error) => sentence(e.message));
}

/** One agent row: mark, name, inline start command field (when installed or configured), version, and fold arrow for
 *  Usage, Account and Questions. Enter or leaving the field keeps the command; Escape restores the earlier valid one;
 *  a refused command keeps the earlier valid one and states what was refused inside the row. */
function AgentRow({ a, usage, open, onToggle }: {
  a: AgentHealth;
  usage: ReturnType<typeof useUsage>;
  open: boolean;
  onToggle: () => void;
}) {
  const saved = commandOf(a.id);
  const [draft, setDraft] = useState(saved);
  const [why, say] = useState('');
  const lastSaved = useRef(saved);
  const attempted = useRef(saved);
  if (lastSaved.current !== saved) {
    lastSaved.current = saved;
    attempted.current = saved;
    setDraft(saved);
  }
  const off = runs(a) && a.signed_in === false, on = runs(a) && !off;
  const fails = a.supported && a.command_fails ? sentence(a.command_fails) : '';
  const state = agentState(a, looking.on, ago(a.checked));
  const mine = a.supported && !!saved;
  const wants = fails || (!on && !off && mine ? up(state) : '');
  const hasField = a.supported && !!a.program && (runs(a) || !!saved);
  const hasUsage = !!usage.error || usage.rows.some((v) => v.agent === a.id);
  const questions = a.questions === 'terminal' || a.permissions === 'terminal' ? 'In its terminal' : '';
  const hasDetails = hasUsage || !!a.identity || !!questions;

  const commit = (raw: string) => {
    const trimmed = raw.trim();
    if (trimmed === saved) {
      if (raw !== saved) setDraft(saved);
      attempted.current = saved;
      if (why) say('');
      return;
    }
    attempted.current = raw;
    void keepCommand(a, raw).then((err) => {
      if (err) {
        say(err);
      } else {
        say('');
        setDraft(trimmed);
        lastSaved.current = trimmed;
        attempted.current = trimmed;
      }
    });
  };

  return (
    <>
      <RowSurface class="line ag" data-s={on || off || mine ? undefined : 'none'} data-agent={a.id}>
        <span class="ag-n"><Glyph agent={a.id} tone={on ? undefined : 'quiet'} /><span class="t" title={a.name}>{a.name}</span></span>
        <span class="ag-v">
          {hasField ? (
            <input
              id={'command-' + a.id}
              class="ag-cmd"
              aria-label={`Command that starts ${a.name}`}
              title={draft || a.program}
              placeholder={a.program}
              spellcheck={false}
              autocomplete="off"
              maxLength={2000}
              value={draft}
              data-refused={!!why}
              onInput={(e) => setDraft(e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.isComposing) return;
                if (e.key === 'Enter') {
                  e.preventDefault();
                  commit(e.currentTarget.value);
                } else if (e.key === 'Escape' && (draft !== saved || why)) {
                  e.preventDefault();
                  e.stopPropagation();
                  setDraft(saved);
                  attempted.current = saved;
                  say('');
                }
              }}
              onBlur={(e) => {
                if (e.currentTarget.value !== attempted.current) commit(e.currentTarget.value);
              }}
            />
          ) : (
            <span class="x" title={a.version ?? undefined}>{a.version}</span>
          )}
          <span class="acts">
            {hasField && a.version && <span class="x ag-ver" title={a.version}>{a.version}</span>}
            {off && <span class="x warn">Signed out</span>}
            {off && canSignIn(a) && <button type="button" class="btn" onClick={() => signInTo(a)}>Sign in</button>}
            {!hasField && wants && (fails ? <Failed as="span" class="x">{wants}</Failed> : <span class="x warn" title={wants}>{wants}</span>)}
          </span>
          {hasDetails ? (
            <button type="button" class="ib chev" aria-expanded={open} aria-label={`${a.name} details`} onClick={(e) => (taking(e), onToggle())}><I n="chev" /></button>
          ) : <span />}
        </span>
        {why && <Refused class="ag-note">{why}</Refused>}
        {!why && hasField && wants && (fails ? <Failed as="span" class="ag-note">{wants}</Failed> : <span class="ag-note warn">{wants}</span>)}
      </RowSurface>
      {open && hasDetails && (
        <div class="ag-d" data-agent={a.id}>
          {hasUsage && <Row name="Usage"><Usage agent={a.id} usage={usage} expanded /></Row>}
          {a.identity && <Row name="Account"><span class="v">{a.identity}</span></Row>}
          {questions && <Row name="Questions"><span class="v">{questions}</span></Row>}
        </div>
      )}
    </>
  );
}

export function AgentsPane() {
  const usage = useUsage();
  useEffect(() => look(), []);
  const [folded, fold] = useState(true), [opened, openRows] = useState<string[]>([]);
  const agents = [...records.agents.values()].filter(agent => isSupportedAgent(agent.id));
  if (!agents.length && looking.on) return <Loading label="Finding agents" />;
  const usual = agent()?.id;
  // Here, or the person's own, or started their own way: such a one stays in sight where its program is missing, to be
  // changed.
  const mine = (a: AgentHealth) => a.supported && !!commandOf(a.id);
  const here = agents.filter((a) => runs(a) || mine(a)), rest = agents.filter((a) => !runs(a) && !mine(a));
  const row = (a: AgentHealth) => (
    <AgentRow
      key={a.id}
      a={a}
      usage={usage}
      open={opened.includes(a.id)}
      onToggle={() => openRows(opened.includes(a.id) ? opened.filter((x) => x !== a.id) : [...opened, a.id])}
    />
  );
  const can = agents.filter((a) => runs(a) && a.signed_in !== false);
  return (
    <>
      {can.length > 0 && <Row name="New tasks start with" hint="For a single task, choose a different agent where you write the task. Local agent models are set in Models.">
        <Choice name="New tasks start with" value={usual ?? ''} all={can.map((a): [string, string] => [a.id, a.name])} set={(id) => setPref({ id: 'agent', patch: id })} />
      </Row>}
      <Row name="When agents start">
        <MenuChip name="When agents start" value={pref('agent_full_permissions') ? 'all' : 'agent'}
          options={[{value:'agent', label:'Use the agent’s permission rules'}, {value:'all', label:'Allow every permission without asking'}]}
          choose={value => setPref({id:'agent_full_permissions', patch:value === 'all'})} />
      </Row>
      <Row name="Let agents use page commands without asking">
        <Switch name="Let agents use page commands without asking" on={pref('agent_board_permissions')} set={patch => setPref({id: 'agent_board_permissions', patch})} />
      </Row>
      <div class="list">
        {here.map(row)}
        {rest.length > 0 && (
          <RowSurface as="button" type="button" class="line fold-l" aria-expanded={!folded} onClick={() => fold(!folded)}>
            <span class="ag-n"><I n="chev" /><span class="t">Not on {HERE}</span></span>
            <span class="x">{rest.length}</span>
          </RowSurface>
        )}
        {!folded && rest.map(row)}
      </div>
      <Row name="Check which agents are signed in" hint="Each agent is asked once after Align52 starts, when you first open Agents or give an agent a task; Check now asks all again.">
        {looking.error && <Failed as="span" class="v">Align52 could not check the agents.</Failed>}
        {/* Quiet while it asks, and keeps the keyboard: a disabled key would drop it to the page. */}
        <button type="button" class={looking.on ? 'btn is-off' : 'btn'} aria-disabled={looking.on} onClick={() => look(true)}>Check now</button>
      </Row>
    </>
  );
}
