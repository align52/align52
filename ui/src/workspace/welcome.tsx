import { Key as ActionKey } from '../kit/key.tsx';
import { Key as Action } from '../kit/index.ts';
import { Failed, Loading } from '../signs/index.tsx';
import type { AgentHealth } from '../../../core/proto/protocol.ts';
import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { keyName } from '../keys.ts';
import { Voice } from '../speech/voice.ts';
import { keyTimes, talkKey } from '../page.ts';
import { local, model } from '../speech/local.ts';
import { voiced } from '../speech/record.ts';
import { Wordmark } from '../wordmark.tsx';
import { Glyph, I, Key, Level } from '../ui.tsx';
import { canSignIn, signInTo } from './agents.tsx';
import { serviceName } from './consent.tsx';
import { Row } from './form.tsx';
import { call, dismiss, fail, page, pref, records, redraw, runs, show, ui } from './model.ts';
import { pickFolder } from './model.ts';
const seen=()=>records.thoughts.size>0||records.prefs.has('setup_hidden')||[...records.projects.values()].some(p=>p.kind==='folder'&&p.open);
import './welcome.css';

export type Step = 'projects' | 'agents' | 'voice';
const STEPS: Step[] = ['projects', 'agents', 'voice'];

/** Whether the welcome is up, and at which step. */
export const welcome = { on: false, step: 'projects' as Step, decided: false };

/** Reopening Welcome starts with the first available setup action. */
export function openSteps(): Step[] {
  return STEPS.filter((s) => s === 'projects' ? ![...records.projects.values()].some(p=>p.kind==='folder'&&p.open)
    : s === 'agents' ? ![...records.agents.values()].some((a) => runs(a) && a.signed_in !== false)
        : !voiced());
}

/** Shows the welcome, at the first step still open (or the one asked for). */
let previousView = 'empty';
export function showWelcome(step?: Step) {
  previousView = ui.view;
  dismiss();
  welcome.on = true;
  welcome.step = step ?? openSteps()[0] ?? 'projects';
  ui.view = 'empty';
  redraw();
}
function leave() {
  stopTrial();
  welcome.on = false;
  show(previousView !== 'empty' && records.projects.get(previousView)?.open ? previousView : 'empty');
}
function next() {
  const at = STEPS.indexOf(welcome.step);
  if (at === STEPS.length - 1) return leave();
  welcome.step = STEPS[at + 1]!;
  page.focus = '.wc';
  redraw();
}

// Opening a sheet or typing before the first records arrive takes precedence over setup.
let clicked = false;
addEventListener('pointerdown', () => (clicked = true), true);
// “Starting a project”. The welcome opens once in an empty, unused window.
export function firstStart() {
  if (welcome.decided) return;
  welcome.decided = true;
  if (seen() || ui.view !== 'empty' || ui.sheet || clicked || keyTimes.last > -Infinity) return;
  welcome.on = true;
  welcome.step = 'projects';
  void call('put', { c: 'prefs', id: 'setup_hidden', patch: false }).catch(fail);
}

/** Settings › About: the welcome again, from the first step. */
export function WelcomeRow() {
  return <Row name="Welcome"><Action onClick={() => showWelcome('projects')}>Show welcome again</Action></Row>;
}

// ——— The page of a step ———

type Act = { label: string; do: () => void; off?: boolean; card?: boolean };
/** One step on one panel: its headline (with `aside`, quiet data beside it), at most a sentence, what it shows, its one
 *  primary action, the quiet ones, and at the foot where the person is and Skip. Return takes the primary action (unless
 *  a control has it), Escape leaves, Skip goes on and leaves the step open. */
function Page({ title, aside, says, primary, other, children }: { title: string; aside?: string; says?: string; primary?: Act; other?: Act; children?: ComponentChildren }) {
  const keys = (e: KeyboardEvent) => {
    if (e.key === 'Enter' && !e.isComposing && primary && !primary.off && !(e.target as HTMLElement).closest('button, input, a')) (e.preventDefault(), primary.do());
  };
  return (
    <div class="wc-i" onKeyDown={keys}>
        <div class="wc-head"><Wordmark /><h1>{title}{aside && <span class="wc-k">{aside}</span>}</h1></div>
        {says && <p class="wc-s">{says}</p>}
        <div class="wc-b">{children}</div>
        <div class="wc-a">
          {primary && !primary.card && <ActionKey rank="primary" type="button" class="key" id="wc-go" disabled={primary.off} onClick={primary.do}><I n="ret" /><span>{primary.label}</span></ActionKey>}
          {other && <ActionKey type="button" class="btn lg" onClick={other.do}>{other.label}</ActionKey>}
        </div>
    </div>
  );
}

// ——— 1. Projects ———

function Projects(){
  return <Page title="Open a project" primary={{label:"Open a folder…",do:()=>void pickFolder().then(opened => { if (opened) welcome.on = false; })}}/>;
}
// ——— 2. Agents ———

function Agents() {
  const [expanded, expand] = useState('');
  const here = [...records.agents.values()].filter((a) => runs(a));
  return (
    <Page title="Your agents" primary={{ label: 'Continue', do: next }}>
      {here.length > 0 && <div class="wc-l">
        {here.map((a: AgentHealth) => (
          <div class="wc-r" key={a.id}>
            <Glyph agent={a.id} size={20} tone={a.signed_in === false ? 'quiet' : undefined} /><button type="button" class="t" title={[a.name, a.version].filter(Boolean).join(' ')}
              aria-expanded={expanded === a.id} onClick={() => expand(expanded === a.id ? '' : a.id)}>{a.name}</button><span class="x">{a.version}</span>
            {a.signed_in === false && canSignIn(a) && <ActionKey type="button" class="btn" onClick={() => signInTo(a)}>Sign in</ActionKey>}
            {expanded === a.id && <p class="wc-agent-detail">{[a.name, a.version].filter(Boolean).join(' ')}</p>}
          </div>
        ))}
      </div>}
    </Page>
  );
}

/** The microphone, between the person's two clicks (and for eight seconds at most): its level is shown, nothing is
 *  recorded or sent. */
let trial: Voice | null = null;
let timer: ReturnType<typeof setInterval> | undefined;
let said = '';
let trialRequest = 0;
function stopTrial() {
  trialRequest++;
  trial?.close();
  trial = null;
  clearInterval(timer);
}
async function tryIt() {
  if (trial) return (stopTrial(), redraw());
  said = '';
  const request = ++trialRequest;
  try {
    const v = await Voice.microphone();
    if (trialRequest !== request) { v.close(); return; }
    trial = v;
    v.onend = () => (stopTrial(), redraw());
    const until = Date.now() + 8000;
    timer = setInterval(() => (Date.now() > until ? stopTrial() : v.update(0.1), redraw()), 100);
  } catch (e) {
    if (trialRequest !== request) return;
    said = e instanceof Error ? e.message : String(e);
  }
  redraw();
}
const size = (bytes: number) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.round(bytes / 1e6)} MB`);

function Voice4() {
  const [readError, reportRead] = useState('');
  const read = () => { reportRead(''); void model().catch(e => reportRead(e instanceof Error ? e.message : String(e))); };
  useEffect(() => { read(); return stopTrial; }, []);
  const [err, say] = useState('');
  const l = local.now, service = pref('speech_by');
  const install = () => (say(''), void model('install').catch((e: unknown) => say(e instanceof Error ? e.message : String(e))));
  const state = service ? `By ${serviceName(service.server)}` : l?.model === 'ready' ? 'Ready' : l?.model === 'fetching' ? 'Downloading' : l?.supported ? 'Not downloaded' : 'Needs a speech service';
  const failure = err || (!service && l?.model === 'failed' && (l.error || 'The speech model could not be read.'));
  return (
    <Page title="Talk instead of typing" primary={{ label: 'Done', do: next }}>
      <dl class="wc-d">
        <dt>Hold to talk</dt><dd><Key k={keyName(talkKey())} /></dd>
        <dt>Microphone</dt>
        <dd>
          <ActionKey type="button" class="btn" onClick={() => void tryIt()}>{trial ? 'Stop' : 'Listen'}</ActionKey>
          {trial && <Level l={trial.level} size={24} />}
          {said && <Failed as="span" class="warn">{said}</Failed>}
        </dd>
        <dt>Speech recognition</dt>
        <dd>
          {!readError && (failure ? <Failed as="span" class="warn">{failure}</Failed> : <span>{state}</span>)}
          {readError && <Failed>Align52 could not read speech recognition. {readError} <ActionKey class="btn" onClick={read}>Read speech settings again</ActionKey></Failed>}
          {l?.model === 'fetching' && <span class="x">{share(l.have, l.of)}</span>}
          {!readError && !service && l?.supported && l.model !== 'ready' && l.model !== 'fetching' && <ActionKey rank="primary" type="button" class="btn" onClick={install}>Download {size(l.of)}</ActionKey>}
          {l?.model === 'fetching' && <Loading local label="Speech model download" transfer={{ have: l.have, total: l.of, stop: () => void model('stop').catch(fail) }} />}
        </dd>
      </dl>
    </Page>
  );
}
const share = (have: number, of: number) => `${Math.floor((100 * have) / Math.max(1, of))}%`;

// ——— The window ———

export function Welcome() {
  useEffect(() => void (page.focus = '.wc'), []);
  const Step = { projects: Projects, agents: Agents, voice: Voice4 }[welcome.step];
  const at = STEPS.indexOf(welcome.step);
  return <div class="welcome" id="main" data-step={welcome.step}>
    <div class="wc" id="wc" tabIndex={-1} onKeyDown={e => {
      if (e.key === 'Escape') { e.preventDefault(); leave(); }
      if (e.key === 'Enter' && !e.isComposing && e.target === e.currentTarget) {
        e.preventDefault();
        e.currentTarget.querySelector<HTMLButtonElement>('#wc-go')?.click();
      }
    }}>
      <div class="wc-stage">
        <Step />
        <footer class="wc-f">
          <ol class="wc-m" aria-label={`Step ${at + 1} of ${STEPS.length}`}>{STEPS.map((s, i) => <li key={s} data-on={i === at || undefined} data-done={i < at || undefined} />)}</ol>
          <ActionKey rank="quiet" type="button" class="wc-skip" onClick={next}>Skip</ActionKey>
        </footer>
      </div>
    </div>
  </div>;
}
