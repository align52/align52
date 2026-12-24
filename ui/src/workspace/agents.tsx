import { SettingsFold } from './settings-fold.tsx';
import { Key as ActionKey } from '../kit/key.tsx';
import { useSessionChoice, sessionDefaults, ModelChip } from './session-controls.tsx';
import { Field, Key } from '../kit/index.ts';
import { isSupportedAgent } from '../pages/person/give.ts';
import { Usage, useUsage } from './usage.tsx';
import { Failed, Loading } from '../signs/index.tsx';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { AgentHealth } from '../../../core/proto/protocol.ts';
import { LOCAL_TARGET } from '../client.ts';
import { envStore, missingCommand } from './environments.ts';
import { pageClient, pageLive } from './target-pages.ts';
import { HERE } from '../system.ts';
import { Glyph, I, ago } from '../ui.tsx';
import { agentState } from '../way.ts';
import { MenuChip, Row, Switch, setPref } from './form.tsx';
import { PagesSetting } from './page-strips.tsx';
import { SandboxSignInRows } from './sandbox-signin.tsx';
import { placeInFocus, LOOSE, call, dismiss, newTerminal, laptopCommands, pref, records, redraw, runs, sentence } from './model.ts';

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
const commandOf = (id: string) => laptopCommands().find((c) => c.agent === id)?.command ?? '';
/** Writes the command of `a` as typed, or none for an empty field: the core's sentence for one it refuses, else none. Its
 *  length is counted in bytes, as the core counts it. */
function keepCommand(a: AgentHealth, typed: string): Promise<string> {
  const command = typed.trim(), rest = laptopCommands().filter((c) => c.agent !== a.id);
  if (new TextEncoder().encode(command).length > 2000) return Promise.resolve(sentence(`The command of ${a.name} is too long, or not one line`));
  const local = pageClient(LOCAL_TARGET);
  if (!local || !pageLive(LOCAL_TARGET)) return Promise.resolve('This computer’s settings are still loading.');
  const network = envStore.environmentById(placeInFocus().target)?.sandbox_network;
  const args = { c: 'prefs' as const, id: 'agent_commands' as const, patch: command ? [...rest, { agent: a.id, command }] : rest,
    ...(network ? { sandbox_network: network } : {}) };
  return local.call('put', args)
    .then(() => '', (e: Error) => sentence(e.message));
}

// Count the leading assignment words, including quoted spaces and unfinished input.
// Only the colour boundary leaves the command field.
function assignmentLength(line: string) {
  let end = 0;
  while (end < line.length) {
    const assignment = /^\s*[A-Za-z_][A-Za-z_0-9]*=/.exec(line.slice(end));
    if (!assignment) break;
    end += assignment[0].length;
    let quote = '';
    while (end < line.length) {
      const c = line[end]!;
      if (!quote && /\s/.test(c)) break;
      end++;
      if (c === '\\' && quote !== "'") end = Math.min(end + 1, line.length);
      else if (quote === c) quote = '';
      else if (!quote && (c === '"' || c === "'")) quote = c;
    }
  }
  return end;
}

export function CommandField({ a, saved = commandOf(a.id), save }: {
  a: AgentHealth; saved?: string; save?: (raw: string) => Promise<string>;
}) {
  const [draft, setDraft] = useState(saved);
  const [why, say] = useState('');
  const lastSaved = useRef(saved);
  const attempted = useRef(saved);
  if (lastSaved.current !== saved) {
    lastSaved.current = saved;
    attempted.current = saved;
    setDraft(saved);
  }
  const [offset, scroll] = useState(0);
  const boundary = assignmentLength(draft);

  const commit = (raw: string) => {
    const trimmed = raw.trim();
    if (trimmed === saved) {
      if (raw !== saved) setDraft(saved);
      attempted.current = saved;
      if (why) say('');
      return;
    }
    attempted.current = raw;
    const write = save ?? (async (value: string) => {
      const error = await keepCommand(a, value);
      if (error) throw Error(error);
      return commandOf(a.id);
    });
    void write(raw).then(visible => {
      if (attempted.current !== raw) return;
      say('');
      setDraft(visible);
      lastSaved.current = visible;
      attempted.current = visible;
    }, (e: Error) => {
      if (attempted.current === raw) say(assignmentLength(raw) ? `Align52 could not save the start command for ${a.name}.` : e.message);
    });
  };

  return <div class="agent-command">
    <Field
      id={'command-' + a.id}
      size="command"
      face="code"
      inputClass="ag-cmd"
      hint={`Command that starts ${a.name}`}
      placeholder={a.program}
      maxLength={2000}
      value={draft}
      refused={why}
      inputStyle={{'--assignment-end': `calc(${boundary}ch - ${offset}px)`}}
      inputProps={{'data-assignments': boundary > 0 || undefined}}
      onScroll={e => scroll((e.currentTarget as HTMLInputElement).scrollLeft)}
      onInput={(v) => setDraft(v)}
      onKeyDown={(e) => {
        if (e.isComposing) return;
        const input = e.currentTarget as HTMLInputElement;
        if (e.key === 'Enter') {
          e.preventDefault();
          commit(input.value);
        } else if (e.key === 'Escape' && (draft !== saved || why)) {
          e.preventDefault();
          e.stopPropagation();
          setDraft(saved);
          attempted.current = saved;
          say('');
        }
      }}
      onBlur={(e) => {
        const value = (e.currentTarget as HTMLInputElement).value;
        if (value !== attempted.current) commit(value);
      }}
    />
  </div>;
}

function AgentRow({ a, usage, open, onToggle }: {
  a: AgentHealth; usage: ReturnType<typeof useUsage>; open: boolean; onToggle: () => void;
}) {
  const selection = useSessionChoice(a.id, pick => {
    const defaults = sessionDefaults().filter(row => row.agent !== a.id);
    if (pick.model || pick.effort) defaults.push({ agent: a.id, ...pick });
    setPref({id: 'session_defaults', patch: defaults});
  });
  const missing = missingCommand(a.command_fails);
  const state = missing ? 'Not installed' : a.installed && !a.supported && a.command_fails ? 'Unavailable' :
    up(agentState(a, looking.on, ago(a.checked))).replace('Not signed in', 'Signed out');
  const installed = runs(a);
  const signedOut = installed && a.signed_in === false;
  const hasField = a.supported && a.program && (installed || commandOf(a.id));
  const hasUsage = usage.rows.some(row => row.agent === a.id);
  const hasDetails = a.identity || a.version || hasUsage || usage.error;
  const commandFailure = !missing && a.command_fails && (assignmentLength(commandOf(a.id))
    ? `Align52 could not start ${a.name} with this command.` : sentence(a.command_fails));
  const effortLabel = (level: string) => level === 'xhigh' ? 'Extra high' : up(level);
  return <div class="agent-entry" data-agent={a.id}>
    <div class="agent-columns">
      <span class="agent-name" title={a.name}><Glyph agent={a.id} tone={installed && !signedOut ? undefined : 'quiet'} /><b>{a.name}</b></span>
      <span class="agent-state" data-out={signedOut || undefined} title={state}>{state}</span>
      {signedOut && canSignIn(a) ? <span class="agent-sign-in"><Key onClick={() => signInTo(a)}>{`Sign in to ${a.name}`}</Key></span> :
        <><span class="agent-plan">{hasUsage && <Usage agent={a.id} usage={usage} />}</span>
        <span class="agent-model">{installed && <ModelChip selection={selection} settings />}</span>
        <span class="agent-effort">{installed && selection.levels.length > 0 &&
          <MenuChip name="Default effort" value={selection.effort ?? ''} label={selection.effort ? effortLabel(selection.effort) : 'Agent default'}
            options={selection.levels.map(value => ({ value, label: effortLabel(value) }))} choose={selection.chooseEffort}/>}</span></>}
      {hasDetails && <ActionKey rank="quiet" square class="ib fold-detail" aria-label={a.name + ' details'} aria-expanded={open} onClick={onToggle}><I n="chev" /></ActionKey>}
    </div>
    {hasField && <CommandField a={a} />}
    {commandFailure && <Failed class="ag-note">{commandFailure}</Failed>}
    <SettingsFold open={open}><div class="agent-details">
      {a.identity && <Row name="Account"><span class="v">{a.identity}</span></Row>}
      {a.version && <Row name="Version"><span class="v mono">{a.version}</span></Row>}
      {(hasUsage || usage.error) && <Row name="Plan usage"><Usage agent={a.id} usage={usage} expanded /></Row>}
    </div></SettingsFold>
  </div>;
}

export function AgentsPane() {
  const usage = useUsage();
  useEffect(() => look(), []);
  const [folded, fold] = useState(true), [opened, openRows] = useState<string[]>([]);
  const agents = [...records.agents.values()].filter(agent => isSupportedAgent(agent.id));
  if (!agents.length && looking.on) return <Loading label="Finding agents" />;
  const lastChecked = Math.max(0, ...agents.map(a => a.checked));
  // Here, or the person's own, or started their own way: such a one stays in sight where its program is missing, to be
  // changed.
  const mine = (a: AgentHealth) => a.supported && !!commandOf(a.id);
  const here = agents.filter(a => a.installed || mine(a)), rest = agents.filter(a => !a.installed && !mine(a));
  const row = (a: AgentHealth) => (
    <AgentRow
      key={a.id}
      a={a}
      usage={usage}
      open={opened.includes(a.id)}
      onToggle={() => openRows(opened.includes(a.id) ? opened.filter((x) => x !== a.id) : [...opened, a.id])}
    />
  );
  return <>
    <div class="agent-columns column-head" aria-hidden="true">
      <span>Agent</span><span>Sign-in</span><span>Plan usage</span><span>New session model</span><span>Effort</span>
    </div>
    {here.map(row)}
    {rest.length > 0 && <button type="button" class="agent-fold" aria-expanded={!folded} onClick={() => fold(!folded)}>
      <I n="chev" />Not on {HERE}<span>{rest.length}</span>
    </button>}
    <SettingsFold open={!folded}>{rest.map(row)}</SettingsFold>
    <h3>All agents</h3>
      <Row name="When agents start">
        <MenuChip name="When agents start" value={pref('agent_full_permissions') ? 'all' : 'agent'}
          options={[{value:'agent', label:'Use the agent’s permission rules'}, {value:'all', label:'Allow every permission without asking'}]}
          choose={value => setPref({id:'agent_full_permissions', patch:value === 'all'})} />
      </Row>
    <Row name="Which agents are signed in">
      {lastChecked > 0 && <span class="v">Checked {ago(lastChecked)}</span>}
      {looking.error && <Failed as="span" class="v">Align52 could not check the agents.</Failed>}
      <span class="to"><Key aria-disabled={looking.on} onClick={() => look(true)}>Check sign-ins now</Key></span>
    </Row>
    <h3>On environments</h3>
    <PagesSetting />
    <SandboxSignInRows />
  </>;
}
