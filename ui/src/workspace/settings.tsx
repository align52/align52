import { SettingsFold } from './settings-fold.tsx';
import { Key as ActionKey } from '../kit/key.tsx';
import { nextFrame } from '../frame.ts';
import { Failed, Loading } from '../signs/index.tsx';
// Settings keeps the selected section and routes every change through its owning service.
import { getVersion } from '@tauri-apps/api/app';
import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { MotionAmbient, SessionRows, Shortcut, TextSize } from '../../../core/proto/protocol.ts';
import type { HostLogin } from '../client.ts';
import { TALK, answerUsual, hit, keyName, recorder, tip } from '../keys.ts';
import { talkKey } from '../page.ts';
import { CALM, HERE, KEPT, KEYS_KEPT, mac } from '../system.ts';
import { ready as hearsHere } from '../speech/local.ts';
import { I, Key } from '../ui.tsx';
import { AgentsPane } from './agents.tsx';
import { EnvironmentsPane } from './environments-pane.tsx';
import { ASKS, UpdateRow, checks, update } from './update.tsx';
import { WelcomeRow } from './welcome.tsx';
import { Field, Key as Action } from '../kit/index.ts';
import './settings.css';
import { Speech, serviceName } from './consent.tsx';
import { ThemeTiles } from './theme-tiles.tsx';
import { Choice, FailedRow, Recorder, Row, Switch, setPref, unfoot } from './form.tsx';
import { call, dismiss, fail, loadTerms, page, pref, redraw, sentence, ui } from './model.ts';

export const SECTIONS = [['general', 'General'], ['agents', 'Agents'], ['environments', 'Environments'], ['appearance', 'Appearance'], ['voice', 'Voice']] as const;
export type Section = (typeof SECTIONS)[number][0];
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
const keeps: [number, string][] = [[30, '30 days'], [90, '90 days'], [365, 'A year'], [0, 'Always']];
const texts: [TextSize, string][] = [['small', 'Small'], ['default', 'Default'], ['large', 'Large']];
const sessionRows: [SessionRows, string][] = [['two_lines', 'Two lines'], ['one_line', 'One line']];
/** The capture key while the person has chosen none, as the core has it (records.rs `Shortcut::capture`): Control-
 *  Option-Space on a Mac, Alt-Shift-Space elsewhere. */
const USUAL: Shortcut = { control: mac, alt: true, shift: !mac, meta: false, code: 'Space' };
/** Who else may hold a key: another app, or the system, in its own name. */
const SYSTEM = mac ? 'macOS' : 'Windows';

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
  return <FailedRow keys={<ActionKey type="button" class="btn" onClick={() => { document.querySelector<HTMLButtonElement>('.set-nav [aria-selected=true]')?.focus(); retry(); }}>Read setting again</ActionKey>}>Align52 could not read {name}.</FailedRow>;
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
        <ActionKey type="button" class="btn" onClick={() => void call('host.login', { open: true }).then((r) => keep(r), fail)}>Open Login Items</ActionKey>{err}
      </Row>
    );
  }
  const hint = mac ? 'Align52’s menu bar icon and shortcuts become available at login.' : 'Align52’s tray icon and shortcuts become available at sign-in.';
  return <Row name={LOGIN} hint={hint}>{toggle}{err}</Row>;
}

const same = (a: Shortcut | null, b: Shortcut | null) => JSON.stringify(a && [a.control, a.alt, a.shift, a.meta, a.code]) === JSON.stringify(b && [b.control, b.alt, b.shift, b.meta, b.code]);

function GeneralPane() {
  const version = useSetting(getVersion);

  const days = pref('keep_days'), stored = pref('capture_key');
  const globalKey = useSetting(readCapture), answerKeys = useSetting(readAnswers);
  const capture = globalKey.value?.key, takes = globalKey.value?.takes !== false;
  const answers = answerKeys.value;
  const setCapture = (key: Shortcut | null) => call('host.capture_key', { key }).then(globalKey.set);
  const setQuestion = (key: Shortcut | null) => call('host.answer_key', { which: 'question', key }).then(answerKeys.set);
  // The stored key is not the one in use: the system refused it when the app started.
  const lost = capture !== undefined && stored && !same(stored, capture);
  const KEY = 'Start a session';
  const keep = 'Keep closed sessions for';
  const waiting = 'Go to the waiting terminal';

  return (
    <>
      <LoginRow />
      {version.failed && <ReadFailure name="the Align52 version" retry={version.retry} />}
      <UpdateRow version={version.value} />
      <h3>Keys from any app</h3>
      {globalKey.failed ? <ReadFailure name="the capture key" retry={globalKey.retry} /> : !takes ? <Row name={KEY} hint={NO_KEYS}><span class="v">None for this copy</span></Row> : <Row name={KEY} hint={lost ? `${keyName(stored!)} is taken by another app or ${SYSTEM}, so ${capture ? `${keyName(capture)} still opens Align52; record a different one.` : `no key opens Align52; record a different one, or use ${keyName(USUAL)}.`}`
        : capture === null ? `${keyName(USUAL)} is taken by another app or ${SYSTEM}, so no key opens Align52; record a different one.`
          : 'Open a New tab.'}>
        {capture !== undefined && <Recorder name={KEY} value={capture} own={!!stored} usual={USUAL} set={setCapture} />}
      </Row>}
      {answerKeys.failed && <ReadFailure name="the waiting terminal key" retry={answerKeys.retry} />}
      {answers && <Row name={waiting} hint={takes && answers.takes !== false ? 'Open the terminal that is waiting for you.' : NO_KEYS}>
        {takes && answers.takes !== false
          ? <Recorder name={waiting} value={answers.question} own={!!pref('question_key')} usual={answerUsual()} set={setQuestion} />
          : <span class="v">None for this copy</span>}
      </Row>}
      <TalkRow name="Hold while you talk" takes={takes} />
      <Row name={keep} hint="Closed sessions keep their answers and terminal history for this long. Waiting sessions stay until you answer.">
        <Choice inline name={keep} value={days} all={keeps.some(([n]) => n === days) ? keeps : [...keeps, [days, `${days} days`]]} set={(v) => setPref({ id: 'keep_days', patch: v })} />
      </Row>
      <PrivacyRows />
    </>
  );
}

function TalkRow({ name, takes = true }: { name: string; takes?: boolean }) {
  return <Row name={name} hint={takes ? "Dictate at the keyboard or into New session." : NO_KEYS}>
    {takes ? <Recorder name={name} value={talkKey()} own={!!pref('talk_key')} usual={TALK}
      set={key => call('host.talk_key', { key })} /> : <span class="v">None for this copy</span>}
  </Row>;
}

function VoicePane() {
  return <Speech><TalkRow name="Key to hold while you talk" /></Speech>;
}

/** “Terminals first”. Appearance sets the type and motion of the workspace. */
function AppearancePane() {
  return (
    <>
      <ThemeTiles />
      <Row name="Text size" hint="Of everything but a terminal, which has its own.">
        <Choice name="Text size" value={pref('text_size')} all={texts} set={(v) => setPref({ id: 'text_size', patch: v })} />
      </Row>
      <Row name="Session rows" hint="Two lines show each session’s state and time under its name; one line fits more sessions in the list.">
        <Choice name="Session rows" value={pref('session_rows')} all={sessionRows} set={(v) => setPref({ id: 'session_rows', patch: v })} />
      </Row>
      <Row name="Effects" hint={`Full animates workspace changes and working agent marks. Still keeps them stationary. ${CALM}, Full behaves as Still.`}>
        <Choice name="Effects" value={pref('motion_ambient') === 'off' ? 'still' : pref('motion_ambient')} all={effects} set={(v) => setPref({ id: 'motion_ambient', patch: v })} />
      </Row>
      <h3>Terminal</h3>
      <TerminalPane />
    </>
  );
}

/** How a terminal reads: applied at once, to every terminal in every window (main.tsx loadLook). */
function TerminalPane() {
  const FONT = 'Font', SIZE = 'Terminal text size', LINES = 'Space between lines';
  const BOLD = 'Bold text in brighter colours', READABLE = 'Adjust text that is hard to read';
  return (
    <>
      <Row name={FONT} hint={`Any fixed-width font installed on ${HERE}; the symbols in prompts show with whichever you choose.`}>
        <Field size="compact" hint={FONT} placeholder="Hack (built in)" maxLength={100} defaultValue={pref('terminal_font')}
          onChange={(v) => setPref({ id: 'terminal_font', patch: v.trim() })} />
      </Row>
      <Row name="Text size" hint="Every terminal changes at once, the agents’ and your own; the rest of Align52 has its size under Appearance.">
        <Choice inline name={SIZE} value={pref('terminal_size')} all={sizes} set={(v) => setPref({ id: 'terminal_size', patch: v })} />
      </Row>
      <Row name={LINES} hint="More space makes long output easier to read, and fewer lines fit.">
        <Choice inline name={LINES} value={pref('terminal_line_height')} all={heights} set={(v) => setPref({ id: 'terminal_line_height', patch: v })} />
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
      <Action aria-expanded={reads} onClick={read}>{'Read ' + name + ' licence'}</Action>
      <SettingsFold open={reads && text !== null}><pre class="instr" tabIndex={0}>{text}</pre></SettingsFold>
    </Row>
  );
}
const To = ({ at, children }: { at: Section; children: string }) =>
  <span class="to"><Action trailing={<I n="chev" />} onClick={() => go(at)}>{children}</Action></span>;

function PrivacyRows() {
  const [licences, showLicences] = useState(false);
  const speech = pref('speech_by'), keys = pref('keys').length > 0;
  const asks = update.now.state !== 'off' && checks();
  return <>
    <h3>What leaves {HERE}</h3>
    <Row name="Your sessions"><span class="v">To the agent you choose</span><To at="agents">Agents</To></Row>
    <Row name="Your voice" hint={speech ? 'The speech service receives your recording.' : hearsHere() ? 'Speech becomes text on this computer.' : 'Voice is not set up.'}>
      <span class="v">{speech ? `To ${serviceName(speech.server)}` : 'Nothing'}</span><To at="voice">Voice</To>
    </Row>
    <Row name="Anything else" hint={asks ? `Align52 checks for updates ${ASKS}.` : undefined}>
      <span class="v">{asks ? 'A check for new versions' : 'Nothing'}</span>
    </Row>
    <h3>Kept on {HERE}</h3>
    <Row name="Your sessions and history"><span class="v">{KEPT[0]!.toUpperCase() + KEPT.slice(1)}</span></Row>
    <Row name="Speech service key"><span class="v">{keys ? KEYS_KEPT : 'None saved'}</span></Row>
    <Row name="Licences"><span class="v">Hack, Nerd Fonts, Whisper and 6 more</span>
      <span class="to"><Action trailing={<I n="chev" />} aria-expanded={licences} onClick={() => showLicences(!licences)}>Read licences</Action></span>
    </Row>
    <SettingsFold open={licences}>
      <Licence name="Hack" what="The terminal's font, MIT and Bitstream Vera" file="Hack-3.003-LICENSE.md" />
      <Licence name="Nerd Fonts symbols" what="Symbols in terminal prompts, MIT" file="NerdFonts-3.4.0-LICENSE.txt" />
      <Licence name="Whisper" what={`The model for speech on ${HERE}, MIT`} file="Whisper-model-LICENSE.txt" />
      <Licence name="whisper.cpp" what="What runs that model, MIT" file="whisper.cpp-1.9.5-LICENSE.txt" />
      <Row name="Libraries" hint="Open source, under the MIT and Apache 2.0 licences; SQLite is in the public domain."><span class="v">xterm.js, Preact, Tauri, Tokio, SQLite</span></Row>
      <p class="note">Product names and marks belong to their makers.</p>
    </SettingsFold>
    <WelcomeRow />
  </>;
}

const PANES: Record<Section, () => ComponentChildren> = {
  general: GeneralPane, agents: AgentsPane,
  environments: EnvironmentsPane, appearance: AppearancePane, voice: VoicePane,
};

export function Settings({ at }: { at: Section }) {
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
      root.current?.removeAttribute('data-pointer');
      // A recorder owns every combination it hears, including the close key.
      if (recorder.on || e.isComposing) return;
      if (hit('⌘W', e)) { e.preventDefault(); e.stopPropagation(); dismiss(); return; }
      const to = SECTIONS.find((_, i) => hit(`⌘${i + 1}`, e));
      if (to) (e.preventDefault(), go(to[0], true));
    };
    window.addEventListener('keydown', keys, true);
    return () => window.removeEventListener('keydown', keys, true);
  }, []);
  // In the list the arrows move, as in any list of sections; the section follows the keyboard.
  const arrows = (e: KeyboardEvent) => {
    const i = SECTIONS.findIndex(([id]) => id === at);
    const to = (e.key === 'ArrowDown' || horizontal && e.key === 'ArrowRight') ? SECTIONS[i + 1] : (e.key === 'ArrowUp' || horizontal && e.key === 'ArrowLeft') ? SECTIONS[i - 1] : e.key === 'Home' ? SECTIONS[0] : e.key === 'End' ? SECTIONS[SECTIONS.length - 1] : undefined;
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
    const available = (x: HTMLElement) => !x.matches(':disabled') && !x.closest('[inert]');
    const stops = (row: Element) => [...row.querySelectorAll<HTMLElement>('button,input,textarea,select,[tabindex="0"]')]
      .filter((x) => x.tabIndex >= 0 && available(x) && x.getClientRects().length);
    const seen = (e: FocusEvent) => {
      const at = e.target as HTMLElement, row = at.closest('.set,.line');
      had = { at, row, index: row ? stops(row).indexOf(at) : -1 };
    };
    const keep = () => {
      const now = document.activeElement;
      if (!had || (now && now !== document.body && now !== had.at) || (had.at.isConnected && available(had.at))) return;
      const near = had.row?.isConnected ? stops(had.row) : [];
      (near[Math.min(Math.max(had.index, 0), near.length - 1)] ?? el.querySelector<HTMLElement>('.set-nav [aria-selected=true]'))?.focus({ preventScroll: true });
    };
    const watch = new MutationObserver(keep);
    el.addEventListener('focusin', seen);
    watch.observe(el, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled', 'inert'] });
    return () => { watch.disconnect(); el.removeEventListener('focusin', seen); };
  }, []);
  const Pane = PANES[at];
  return (
    // A press of any button here takes the keyboard to it, as `taking` does (form.tsx): WebKit gives none to a button
    // it clicked, so the keys after a click would start from the sheet.
    <div ref={root} class="settings" onPointerDownCapture={e => e.currentTarget.setAttribute('data-pointer', '')} onClickCapture={(e) => (e.detail > 0 && (e.target as HTMLElement).closest?.('button')?.focus({preventScroll:true}))}>
      <div class="settings-light" aria-hidden="true"/>
      <div ref={nav} class="set-nav" role="tablist" aria-label="Settings" aria-orientation={horizontal ? 'horizontal' : 'vertical'} onKeyDown={arrows}>
        {SECTIONS.map(([id, name], i) => (
          <button type="button" role="tab" id={`set-tab-${id}`} aria-selected={id === at} title={tip(name, `⌘${i + 1}`)} aria-controls="set-pane" tabIndex={id === at ? 0 : -1} onClick={() => go(id)}>
            <span>{name}</span><Key k={`⌘${i + 1}`} />
          </button>
        ))}
      </div>
      <div class="set-pane" id="set-pane" role="tabpanel" aria-labelledby={`set-tab-${at}`} key={at}><Pane /></div>
    </div>
  );
}
