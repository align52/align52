import { nextFrame } from '../frame.ts';
import { Failed, Loading } from '../signs/index.tsx';
// Settings: one sheet, its sections listed at its left, one section shown at a time, each on its numbered key. The
// sections are what a person comes here to do, the most frequent and the most consequential first: what happens to a
// thought, which agents run the work, which model finds the project of a task, the projects, how voice becomes text, how the app
// looks, how a terminal reads, and what the app is and sends. Each row is one decision (form.tsx Row): a label that
// reads by itself and names what the person decides, and the answer readable at a glance with its options completing the
// label's sentence. What changes for them is its hint, one sentence in plain words, said in the foot of the window while
// the row has the pointer or the keyboard and nowhere else; a problem says what to do, and stays in the row.
// Every choice the core keeps is a preference (`prefs`), written at once, so all open windows follow;
// nothing is shown that the core cannot keep.
import { getVersion } from '@tauri-apps/api/app';
import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { MotionAmbient, SessionRows, Shortcut, TextSize } from '../../../core/proto/protocol.ts';
import type { HostLogin } from '../client.ts';
import { type Answering, TALK, answerUsual, hit, keyName, recorder, tip } from '../keys.ts';
import { serves, talkKey } from '../page.ts';
import { CALM, HERE, KEPT, KEYS_KEPT, mac } from '../system.ts';
import { ready as hearsHere } from '../speech/local.ts';
import { BrandMark, I, Key } from '../ui.tsx';
import { AgentsPane } from './agents.tsx';
import { ProjectsPane } from './projects.tsx';
import { ASKS, UpdateRow, checks, update } from './update.tsx';
import { WelcomeRow } from './welcome.tsx';
import { ModelsPane } from './models.tsx';
import { Speech, serviceName } from './consent.tsx';
import { Choice, FailedRow, Recorder, Row, Switch, setPref, unfoot } from './form.tsx';
import { agent, agentName, call, closeSettings, fail, loadTerms, page, pref, records, redraw, sentence, ui } from './model.ts';

export const SECTIONS = [['thoughts', 'Tasks'], ['agents', 'Agents'], ['models', 'Models'], ['projects', 'Projects'], ['voice', 'Voice'], ['appearance', 'Appearance'], ['terminal', 'Terminal'], ['about', 'About']] as const;
export type Section = (typeof SECTIONS)[number][0];
/** The section last shown: Settings opens there again unless a link asks for another. */
export const shown = { at: 'thoughts' as Section };
/** Shows a section. The keyboard goes to its place in the list: what had it may be a control of the section left. Gone
 *  to by a key (an arrow in the list, ⌘ and its number), the keyboard is moved there at once, in the key's own event, so
 *  it shows its ring as after Tab; a move made after the render is a script's, which shows none (page.ts focus). */
function go(at: Section, byKey = false) {
  ui.sheet = { kind: 'settings', at };
  if (byKey) document.getElementById(`set-tab-${at}`)?.focus({ preventScroll: true });
  // Once it has rendered, not in the next frame: a window that is not drawn (a locked screen, a runner) has none.
  page.focus = `#set-tab-${at}`;
  redraw();
}

const effects: [MotionAmbient, string][] = [['still', 'Still'], ['breathing', 'Full']];
// Sizes whose cells differ by a whole pixel in the Default face.
const sizes: [number, string][] = [12, 14, 15, 16, 18].map((n) => [n, String(n)]);
const heights: [number, string][] = [[100, '1.0'], [110, '1.1'], [120, '1.2'], [130, '1.3']];
const FONTS = ['Hack Nerd Font Mono', 'JetBrains Mono', 'Fira Code', 'SF Mono', 'Menlo'];
const returns: [boolean, string][] = [[true, 'Sends the task'], [false, 'Starts a new line']];
const keeps: [number, string][] = [[0, 'Never'], [30, '30 days'], [90, '90 days'], [365, 'A year']];
const texts: [TextSize, string][] = [['small', 'Small'], ['default', 'Default'], ['large', 'Large']];
const sessionRows: [SessionRows, string][] = [['two_lines', 'Two lines'], ['one_line', 'One line']];
/** The days finished thoughts are kept, as a person says them. */
const daysName = (days: number) => keeps.find(([n]) => n === days)?.[1].toLowerCase() ?? `${days} days`;

/** The capture key while the person has chosen none, as the core has it (records.rs `Shortcut::capture`): Control-
 *  Option-Space on a Mac, Alt-Shift-Space elsewhere. */
const USUAL: Shortcut = { control: mac, alt: true, shift: !mac, meta: false, code: 'Space' };
/** Who else may hold a key: another app, or the system, in its own name. */
const SYSTEM = mac ? 'macOS' : 'Windows';
/** The key that takes a thought on its way back, and the key that ends a line. */
const RETURN = mac ? 'Return' : 'Enter';

/** Ignore replies from a section the person has left or a read they have retried. */
function useSetting<T>(read: () => Promise<T>, available = true) {
  const [value, set] = useState<T>();
  const [failed, failRead] = useState(false);
  const [attempt, attemptRead] = useState(0);
  useEffect(() => {
    if (!available) return;
    let current = true;
    void read().then(v => { if (current) set(v); }, () => { if (current) failRead(true); });
    return () => { current = false; };
  }, [available, attempt, read]);
  return { value, set, failed, retry: () => { failRead(false); attemptRead(n => n + 1); } };
}
function ReadFailure({ name, retry }: { name: string; retry: () => void }) {
  return <FailedRow keys={<button type="button" class="btn" onClick={() => { document.querySelector<HTMLButtonElement>('.set-nav [aria-selected=true]')?.focus(); retry(); }}>Read setting again</button>}>Align52 could not read {name}.</FailedRow>;
}
const readCapture = () => call('host.capture_key', {});
const readLogin = () => call('host.login', {});
const readAnswers = () => call('host.answer_key', {});
/** What a row of a global key says in a copy that takes none, in place of its recorder. */
const NO_KEYS = 'This copy is Align52 Review, which takes no keys from other apps, so they stay your own Align52’s.';
const LOGIN = 'Open Align52 when the computer starts';
/** Why a copy cannot be opened at login, in the person's words. */
const NOT_HERE: Record<Extract<HostLogin, { state: 'unavailable' }>['why'], string> = {
  review: 'This copy is Align52 Review, which never opens by itself; your own Align52 can.',
  check: 'This copy runs for a check, so it never opens by itself.',
  unsigned: 'Only a signed Align52 app can open when you log in, and this copy is not one; the Align52 you install can.',
  unsupported: 'Opening at login is unavailable on Linux.',
  uninstalled: 'Only the Align52 its installer put in place can open when you sign in, and this copy is not that one.',
};
/** The row: a switch, read back from the system after every change; on a Mac, macOS may first ask the person to allow
 *  it in Login Items, which the row opens. What the system refuses is said under it. */
function LoginRow() {
  const { value: login, set: keep, failed, retry } = useSetting(readLogin);
  const [said, say] = useState('');
  if (failed) return <ReadFailure name="login status" retry={retry} />;
  if (!login) return null;
  const set = (on: boolean) => void call('host.login', { on }).then((r) => (keep(r), say('')), (e: unknown) => say(sentence(e instanceof Error ? e.message : String(e))));
  const err = said && <Failed as="span" class="v">{said}</Failed>;
  if (login.state === 'unavailable') return <Row name={LOGIN} hint={NOT_HERE[login.why]}><span class="v">{{review: 'Unavailable in Align52 Review', check: 'Unavailable in a test build', unsigned: 'Requires a signed Align52 app', uninstalled: 'Requires an installed copy of Align52', unsupported: 'Unavailable on Linux'}[login.why]}</span>{err}</Row>;
  const toggle = <Switch on={login.state !== 'off'} name={LOGIN} set={set} />;
  if (login.state === 'approve') {
    return (
      <Row name={LOGIN} hint="macOS opens Align52 when you log in once you allow it under Login Items in System Settings.">
        {toggle}<span class="v">Waiting for you to allow it</span>
        <button type="button" class="btn" onClick={() => void call('host.login', { open: true }).then((r) => keep(r), fail)}>Open Login Items</button>{err}
      </Row>
    );
  }
  const hint = mac ? 'Align52’s menu bar icon and shortcuts become available at login.' : 'Align52’s tray icon and shortcuts become available at sign-in.';
  return <Row name={LOGIN} hint={hint}>{toggle}{err}</Row>;
}

const ANSWER_ROWS: [Answering, string, string][] = [
  ['question', 'Key to go to an agent’s question, from any app', 'Opens the waiting question'],
  ['yes', 'Key to answer Yes, from any app', 'Answers Yes to the waiting question'],
  ['no', 'Key to answer No, from any app', 'Answers No to the waiting question'],
];
const same = (a: Shortcut | null, b: Shortcut | null) => JSON.stringify(a && [a.control, a.alt, a.shift, a.meta, a.code]) === JSON.stringify(b && [b.control, b.alt, b.shift, b.meta, b.code]);

/** How a thought gets in and what happens to it once it is sent: the key from any app first, whether Align52 opens when
 *  the computer starts (the key does nothing until it runs), the keys that answer a question from any app, then where
 *  the tab hangs (Windows), what Return does, how long a sent thought waits, and when finished ones are deleted. */
function ThoughtsPane() {

  const sends = pref('return_sends'), days = pref('keep_days'), stored = pref('capture_key');
  const globalKey = useSetting(readCapture), answerKeys = useSetting(readAnswers);
  const capture = globalKey.value?.key, takes = globalKey.value?.takes !== false;
  const answers = answerKeys.value;
  const setCapture = (key: Shortcut | null) => call('host.capture_key', { key }).then(globalKey.set);
  const setAnswer = (which: Answering) => (key: Shortcut | null) => call('host.answer_key', { which, key }).then(answerKeys.set);
  // The stored key is not the one in use: the system refused it when the app started.
  const lost = capture !== undefined && stored && !same(stored, capture);
  const KEY = 'Key to start a session, from any app', ENDS = `${RETURN} key when writing a task`;
  const DELETE = 'Delete finished tasks after';

  return (
    <>
      {globalKey.failed ? <ReadFailure name="the capture key" retry={globalKey.retry} /> : !takes ? <Row name={KEY} hint={NO_KEYS}><span class="v">None for this copy</span></Row> : <Row name={KEY} hint={lost ? `${keyName(stored!)} is taken by another app or ${SYSTEM}, so ${capture ? `${keyName(capture)} still opens Align52; record a different one.` : `no key opens Align52; record a different one, or use ${keyName(USUAL)}.`}`
        : capture === null ? `${keyName(USUAL)} is taken by another app or ${SYSTEM}, so no key opens Align52; record a different one.`
          : 'Tap the key to open New session. Hold the key in another app to speak.'}>
        {capture !== undefined && <Recorder name={KEY} value={capture} own={!!stored} usual={USUAL} set={setCapture} />}
      </Row>}
      <LoginRow />
      {answerKeys.failed && <ReadFailure name="the answer keys" retry={answerKeys.retry} />}
      {answers && ANSWER_ROWS.map(([which, name, hint]) => (
        answers.takes !== false && takes ? (
          <Row key={which} name={name} hint={hint}>
            <Recorder name={name} value={answers![which]} own={!!pref(`${which}_key`)} usual={answerUsual(which)} set={setAnswer(which)} />
          </Row>
        ) : <Row key={which} name={name} hint={NO_KEYS}><span class="v">None for this copy</span></Row>
      ))}
      <Row name={ENDS} hint={`${sends ? `Shift${mac ? '-' : '+'}${RETURN} starts a new line instead` : `${mac ? 'Command-Return' : 'Ctrl+Enter'} sends it`}; in a reply to an agent, ${RETURN} always sends.`}>
        <Choice name={ENDS} value={sends} all={returns} set={(v) => setPref({ id: 'return_sends', patch: v })} />
      </Row>
      <Row name={DELETE} hint={days ? 'Tasks you have read go that long after they finish, with their answers and terminal history; anything waiting for you stays.'
        : 'Every finished task stays, with its answers and the history of the terminal its agent ran in.'}>
        <Choice name={DELETE} value={days} all={keeps.some(([n]) => n === days) ? keeps : [...keeps, [days, `${days} days`]]} set={(v) => setPref({ id: 'keep_days', patch: v })} />
      </Row>
    </>
  );
}

/** How voice becomes text (consent.tsx), and the key held to talk: stored as the preference it is, which the core
 *  holds to the rule of a shortcut. The focused field hears the key locally, and the host hears it while another app has the keyboard. */
function VoicePane() {
  // Through the host, as every key a person records: one another app holds would never reach Align52 (keys.rs).
  const setTalk = (key: Shortcut | null) => call('host.talk_key', { key });
  const TALKS = 'Key to hold while you talk', set = !!pref('speech_by') || hearsHere();
  return (
    <>
      <Speech />
      <Row name={TALKS} hint={set ? 'The talk key starts a spoken task from another app and dictates into the focused field in Align52.'
        : 'Voice is not set up yet: choose above where your speech becomes text.'}>
        <Recorder name={TALKS} value={talkKey()} own={!!pref('talk_key')} usual={TALK} set={setTalk} />
      </Row>
    </>
  );
}

/** “Terminals first”. Appearance sets the type and motion of the workspace. */
function AppearancePane() {
  return (
    <>
      <Row name="Text size" hint="Of everything but a terminal, which has its own.">
        <Choice name="Text size" value={pref('text_size')} all={texts} set={(v) => setPref({ id: 'text_size', patch: v })} />
      </Row>
      <Row name="Session rows" hint="Two lines show each session’s state and time under its name; one line fits more sessions in the list.">
        <Choice name="Session rows" value={pref('session_rows')} all={sessionRows} set={(v) => setPref({ id: 'session_rows', patch: v })} />
      </Row>
      <Row name="Effects" hint={`Full animates workspace changes and working agent marks. Still keeps them stationary. ${CALM}, Full behaves as Still.`}>
        <Choice name="Effects" value={pref('motion_ambient') === 'off' ? 'still' : pref('motion_ambient')} all={effects} set={(v) => setPref({ id: 'motion_ambient', patch: v })} />
      </Row>
    </>
  );
}

/** How a terminal reads: applied at once, to every terminal in every window (main.tsx loadLook). */
function TerminalPane() {
  const FONT = 'Font in terminals', SIZE = 'Text size in terminals', LINES = 'Space between lines in terminals';
  const BOLD = 'Show bold text in brighter colours', READABLE = 'Adjust text that is hard to read';
  return (
    <>
      <Row name={FONT} hint={`Any fixed-width font installed on ${HERE}; the symbols in prompts show with whichever you choose.`}>
        <input class="text" list="fonts" placeholder="Hack (built in)" aria-label={FONT} spellcheck={false} maxLength={100} defaultValue={pref('terminal_font')}
          onChange={(e) => setPref({ id: 'terminal_font', patch: e.currentTarget.value.trim() })} />
        <datalist id="fonts">{FONTS.map((f) => <option value={f} />)}</datalist>
      </Row>
      <Row name={SIZE} hint="Every terminal changes at once, the agents’ and your own; the rest of Align52 has its size under Appearance.">
        <Choice name={SIZE} value={pref('terminal_size')} all={sizes} set={(v) => setPref({ id: 'terminal_size', patch: v })} />
      </Row>
      <Row name={LINES} hint="More space makes long output easier to read, and fewer lines fit.">
        <Choice name={LINES} value={pref('terminal_line_height')} all={heights} set={(v) => setPref({ id: 'terminal_line_height', patch: v })} />
      </Row>
      <Row name={BOLD} hint="As most terminals draw it; off, bold text keeps the colour its program gave it.">
        <Switch on={pref('terminal_bold_bright')} name={BOLD} set={(on) => setPref({ id: 'terminal_bold_bright', patch: on })} />
      </Row>
      <Row name={READABLE} hint="A colour too close to what is behind it is changed until it reads; off, every colour is as its program asked.">
        <Switch on={pref('terminal_contrast')} name={READABLE} set={(on) => setPref({ id: 'terminal_contrast', patch: on })} />
      </Row>
    </>
  );
}

/** A licence shipped with the app (ui/public/licenses), its words behind one quiet line. */
function Licence({ name, what, file }: { name: string; what: string; file: string }) {
  const [text, setText] = useState<string | null>(null);
  const [reads, setReads] = useState(false);
  const read = () => {
    setReads(!reads);
    if (text === null) void fetch(`licenses/${file}`).then((r) => (r.ok ? r.text() : Promise.reject(new Error(r.statusText)))).then(setText, () => setText('This licence could not be read.'));
  };
  return (
    <Row name={name}>
      <span class="v">{what}</span>
      <button type="button" class="disc" aria-expanded={reads} onClick={read}><I n="chev" /><span>The licence</span></button>
      {reads && text !== null && <pre class="instr" tabIndex={0}>{text}</pre>}
    </Row>
  );
}
const To = ({ at, children }: { at: Section; children: ComponentChildren }) => <button type="button" class="btn to" onClick={() => go(at)}>{children}<I n="chev" /></button>;

/** What the app is, and an honest account of what leaves this Mac, each line leading to the section that decides it. */
function AboutPane() {
  const version = useSetting(getVersion);
  const speech = pref('speech_by'), usual = agent(), days = pref('keep_days'), keys = pref('keys').length > 0;
  // A build made here never asks for a new version, nor one whose switch the person turned off; until the host has
  // said, this one may.
  const asks = update.now.state !== 'off' && checks();
  const kept = `${KEYS_KEPT[0]!.toLowerCase()}${KEYS_KEPT.slice(1)}`;
  return (
    <>
      <div class="about-brand"><BrandMark size={96} shaded /><div class="about-brand-name">Align52</div></div>
      {version.failed ? <ReadFailure name="the Align52 version" retry={version.retry} /> :
        <Row name="Align52 version">{version.value ? <span class="v">{version.value}</span> : <Loading local label="Reading Align52 version" />}</Row>}
      <UpdateRow />
      <WelcomeRow />
      <h3>What leaves {HERE}</h3>
      <Row name="Your tasks" hint={`Each goes to the agent that runs it${usual ? ` (${agentName(usual.id)} unless you choose another)` : ''}, in a terminal on ${HERE} under that agent’s own sign-in.`}>
        <span class="v">To the selected agent</span><To at="agents">Agents</To>
      </Row>
      <Row name="Your voice" hint={speech ? 'Align52 sends the recording when you finish dictating.' : hearsHere() ? `What you say becomes text on ${HERE}; only its model came once, from huggingface.co.` : 'Voice is not set up, so nothing is recorded.'}>
        <span class="v">{speech ? `To ${serviceName(speech.server)}` : 'Nothing'}</span><To at="voice">Voice</To>
      </Row>
      <Row name="Anything else" hint={asks ? `Align52 asks GitHub for a new version ${ASKS}; it has no account and reports nothing else.` : 'Align52 has no account and reports nothing about what you do.'}>
        <span class="v">{asks ? 'A check for new versions' : 'Nothing'}</span>
      </Row>
      <h3>Kept on {HERE}</h3>
      <Row name="Your tasks and history" hint={`Kept ${KEPT}; ${days ? `a finished task goes ${daysName(days)} after it ends` : 'finished tasks stay until you choose a time under Tasks'}.`}>
        <span class="v">In Align52’s folder</span><To at="thoughts">Tasks</To>
      </Row>
      <Row name="Speech service key" hint={keys ? 'Align52 reads it only to send a recording, and never shows it again.' : `A key you give a speech service is kept ${kept} and never shown again.`}>
        <span class="v">{keys ? KEYS_KEPT : 'None saved'}</span>
      </Row>
      <h3>Licences</h3>
      <Licence name="Hack" what="The terminal's font, MIT and Bitstream Vera" file="Hack-3.003-LICENSE.md" />
      <Licence name="Nerd Fonts symbols" what="Symbols in terminal prompts, MIT" file="NerdFonts-3.4.0-LICENSE.txt" />
      <Licence name="Whisper" what={`The model for speech on ${HERE}, MIT`} file="Whisper-model-LICENSE.txt" />
      <Licence name="whisper.cpp" what="What runs that model, MIT" file="whisper.cpp-1.9.5-LICENSE.txt" />
      <Row name="Libraries" hint="Open source, under the MIT and Apache 2.0 licences; SQLite is in the public domain."><span class="v">xterm.js, Preact, Tauri, Tokio, SQLite</span></Row>
      <p class="note">Product names and marks belong to their makers.</p>
    </>
  );
}

const PANES: Record<Section, () => ComponentChildren> = {
  thoughts: () => <ThoughtsPane />, agents: () => <AgentsPane />, models: () => serves('settings.models') ? <ModelsPane /> : null, projects: () => <ProjectsPane />, voice: () => <VoicePane />,
  appearance: () => <AppearancePane />, terminal: () => <TerminalPane />, about: () => <AboutPane />,
};

export function Settings({ at: requested }: { at: Section }) {
  const sections = SECTIONS;
  const at = requested;
  shown.at = at;
  const nav = useRef<HTMLDivElement>(null);
  const [horizontal, orient] = useState(false);
  useLayoutEffect(() => {
    const el = nav.current!;
    const sync = () => {
      orient(getComputedStyle(el).flexDirection === 'row');
      el.querySelector('[aria-selected=true]')?.scrollIntoView({block:'nearest', inline:'nearest'});
    };
    // Turning the list sideways redraws the open section, which can resize elements it holds that are observed too: it
    // is written in the next frame.
    const synced = nextFrame(sync), observer = new ResizeObserver(synced);
    observer.observe(el);
    sync();
    return () => (observer.disconnect(), synced.cancel());
  }, [at]);
  useEffect(() => void loadTerms(), []);
  // The foot's hint belongs to a row of the section shown: gone with it.
  useLayoutEffect(() => unfoot, [at]);
  // A section by its key, numbered in the order of the list, from anywhere in the sheet, and only while it is up: the
  // keys go with it the moment it goes (a key pressed right after ⌘W would bring it back).
  useLayoutEffect(() => {
    const keys = (e: KeyboardEvent) => {
      // A recorder owns every combination it hears, including the close key.
      if (recorder.on || e.isComposing) return;
      if (hit('⌘W', e)) { e.preventDefault(); e.stopPropagation(); closeSettings(); return; }
      const to = sections.find((_, i) => hit(`⌘${i + 1}`, e));
      if (to) (e.preventDefault(), go(to[0], true));
    };
    window.addEventListener('keydown', keys, true);
    return () => window.removeEventListener('keydown', keys, true);
  }, []);
  // In the list the arrows move, as in any list of sections; the section follows the keyboard.
  const arrows = (e: KeyboardEvent) => {
    const i = sections.findIndex(([id]) => id === at);
    const to = (e.key === 'ArrowDown' || horizontal && e.key === 'ArrowRight') ? sections[i + 1] : (e.key === 'ArrowUp' || horizontal && e.key === 'ArrowLeft') ? sections[i - 1] : e.key === 'Home' ? sections[0] : e.key === 'End' ? sections[sections.length - 1] : undefined;
    if (!to) return;
    e.preventDefault();
    go(to[0], true);
  };
  // After an action the keyboard stays with the person: where the control that had it goes (Download model becomes
  // Stop, Check again goes while it checks) or becomes disabled, the control in its place in the same row takes it,
  // else the row's last, else the section's tab. It never falls to the page, where no key of the sheet acts.
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = root.current!;
    let had: { at: HTMLElement; row: Element | null; index: number } | null = null;
    const stops = (row: Element) => [...row.querySelectorAll<HTMLElement>('button,input,textarea,select,[tabindex="0"]')]
      .filter((x) => x.tabIndex >= 0 && !x.matches(':disabled') && x.getClientRects().length);
    const seen = (e: FocusEvent) => {
      const at = e.target as HTMLElement, row = at.closest('.set,.line');
      had = { at, row, index: row ? stops(row).indexOf(at) : -1 };
    };
    const keep = () => {
      const now = document.activeElement;
      if (!had || (now && now !== document.body && now !== had.at) || (had.at.isConnected && !had.at.matches(':disabled'))) return;
      const near = had.row?.isConnected ? stops(had.row) : [];
      (near[Math.min(Math.max(had.index, 0), near.length - 1)] ?? el.querySelector<HTMLElement>('.set-nav [aria-selected=true]'))?.focus({ preventScroll: true });
    };
    const watch = new MutationObserver(keep);
    el.addEventListener('focusin', seen);
    watch.observe(el, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled'] });
    return () => { watch.disconnect(); el.removeEventListener('focusin', seen); };
  }, []);
  return (
    // A press of any button here takes the keyboard to it, as `taking` does (form.tsx): WebKit gives none to a button
    // it clicked, so the keys after a click would start from the sheet.
    <div ref={root} class="settings" onClickCapture={(e) => (e.detail > 0 && (e.target as HTMLElement).closest?.('button')?.focus())}>
      <div ref={nav} class="set-nav" role="tablist" aria-label="Settings" aria-orientation={horizontal ? 'horizontal' : 'vertical'} onKeyDown={arrows}>
        {sections.map(([id, name], i) => (
          <button type="button" role="tab" id={`set-tab-${id}`} aria-selected={id === at} title={tip(name, `⌘${i + 1}`)} aria-controls="set-pane" tabIndex={id === at ? 0 : -1} onClick={() => go(id)}>
            <span>{name}</span><Key k={`⌘${i + 1}`} />
          </button>
        ))}
      </div>
      <div class="set-pane" id="set-pane" role="tabpanel" aria-labelledby={`set-tab-${at}`} key={at}>{PANES[at]()}</div>
    </div>
  );
}
