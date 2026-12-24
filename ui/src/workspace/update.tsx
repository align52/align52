import { SettingsFold } from './settings-fold.tsx';
import { Key as ActionKey } from '../kit/key.tsx';
import { Key as Action } from '../kit/index.ts';
import { Failed } from '../signs/index.tsx';
// New versions, as the host tells them (host/src/update.rs), and a newer core that waits to take over from the running
// one (core.retire): one notice above the foot of the sidebar while either waits, the restart window behind its key
// (restart.tsx), and a row in Settings › General that says the same. About asks when it is shown while the person lets
// Align52 ask by itself (the `update_checks` preference, its switch). Nothing is installed and nothing restarts but at
// the person's word; nothing interrupts. On a Mac installing restarts nothing: the restart waits for its own key. On
// Windows the installer closes Align52 itself, so installing is the restart of the app there.
import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { getVersion } from '@tauri-apps/api/app';
import type { HostUpdate } from '../client.ts';
import { Key as Press } from '../kit/key.tsx';
import { BrandMark, I } from '../ui.tsx';
import { LimitMeter } from './meter.tsx';
import { mac } from '../system.ts';
import { Row, Switch, setPref } from './form.tsx';
import { call, open, pref, records, redraw } from './model.ts';
import { type UpdateNoticeModel, noticeModel, restartLabel } from './update-plan.ts';

export const update = {
  now: { state: 'unknown' } as HostUpdate,
  /** The version of the Align52 that runs (the Tauri app's), once read. */
  running: null as string | null,
  /** The version whose release notes About shows open (the notice's Notes). */
  notesFor: '',
};

/** When a released build asks GitHub for a new version (host/src/update.rs): when About is shown, and at the first
 *  capture of a day. A build made on a person's own machine never asks: the host says `off`. */
export const ASKS = 'when General opens and at the first session capture of the day';

/** What the host said, by its `ui` event or a reply. */
export function heard(said: HostUpdate | null) {
  // A host without the call (a check's stand-in) answers nothing: nothing changes.
  if (!said?.state) return;
  update.now = said;
  redraw();
}

const message = (reason: unknown) => (reason instanceof Error ? reason.message : String(reason));

/** Where things stand; with `look`, the host asks GitHub now if the person lets it ask by itself; `now`: they asked. */
export const askUpdate = (look = false, now = false) => call('host.update', look ? { look, ...(now ? { now } : {}) } : {}).then(heard, reason => heard({state:'failed', operation:'check', kind:'Check failed', details:message(reason), version:null, why:'Align52 could not check for updates.'}));

/** Installs the version found (again, after a failed download or install). */
export const install = () => {
  const u = update.now;
  const version = u.state === 'available' || u.state === 'failed' ? u.version : null;
  void call('host.update', { install: true }).then(heard, reason => heard({state:'failed', operation:'install', kind:'Install failed', details:message(reason), version, why:'Align52 could not install the update.'}));
};

/** Whether the person lets Align52 ask by itself: on until they turn it off. */
export const checks = () => pref('update_checks');

let versionAsked = false;
function runningVersion() {
  if (!versionAsked) {
    versionAsked = true;
    getVersion().then(v => { update.running = v; redraw(); }, () => {});
  }
  return update.running;
}

/** The one notice of a new version or a waiting restart, or null while nothing waits. */
export const notice = (): UpdateNoticeModel | null => noticeModel(update.now, !!records.glance?.retiring, runningVersion());

/** The restart window: what stops, what comes back, and the key that restarts. */
export const openRestart = () => open({ kind: 'restart' });

const openNotes = (version: string) => {
  update.notesFor = version;
  open({ kind: 'settings', at: 'general' });
};

/** What the notice's keys say and do, in words a person can judge them by before pressing. Installing never stops a
 *  session: the core that runs them stays (host/src/core.rs abandon), and a newer one waits for the restart window. */
const installs = (version: string) => mac
  ? [`Installs Align52 ${version}.`, 'Align52 restarts only when you say.', 'Your sessions keep running.']
  : [`Installs Align52 ${version}.`, 'Align52 closes and opens again by itself.', 'Your sessions keep running.'];
/** The word on the key that installs: on Windows the installer closes Align52 and opens it again, so it says so. */
const installWord = mac ? 'Install' : 'Install and restart';
const restarts = (version: string | null) =>
  [`Shows what stops and what comes back first.`, `${restartLabel(version)} from there, when you say.`];

/** A key of the notice with its hint above it, as the foot's keys have theirs (window.css .foot-hint). */
function Hinted({ lines, children }: { lines: string[]; children: ComponentChildren }) {
  return <span class="foot-key">{children}
    <span class="foot-hint lines" aria-hidden="true"><b>{lines[0]}</b>{lines.slice(1).map(line => <span key={line}>{line}</span>)}</span>
  </span>;
}

/** Where the notice's one row gives way, as its parts measure: `name`, the word "Align52" before the version; then
 *  `notes`, the Notes key (the notes stay in Settings › General). A part given way stands out of the row, unseen and
 *  measured, so the answer is the same whatever is drawn. Never a second row, never a key cut off. */
type Give = 'name' | 'notes' | 'mark' | undefined;
function measureNotice(row: HTMLElement): Give {
  const style = getComputedStyle(row), gap = parseFloat(style.columnGap) || 0;
  const width = (e: Element | null) => (e ? e.getBoundingClientRect().width : 0);
  const room = row.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  const mark = row.querySelector<HTMLElement>(':scope>.un-m'), notes = row.querySelector(':scope>.un-end>.un-notes');
  const end = row.querySelector<HTMLElement>(':scope>.un-end'), endGap = end ? parseFloat(getComputedStyle(end).columnGap) || 0 : 0;
  const markW = mark ? width(mark) + (parseFloat(getComputedStyle(mark).marginRight) || 0) + gap : 0;
  // A failure's sentence keeps its words before the mark keeps its place: the mark gives way, the sentence stays whole.
  const why = row.querySelector<HTMLElement>(':scope>.un-fail>.un-why');
  if (why) return markW + why.scrollWidth + gap + width(end) <= room ? undefined : 'mark';
  const name = row.querySelector<HTMLElement>(':scope>.un-t>.un-n');
  if (!name) return undefined;
  const nameW = width(name) + (parseFloat(getComputedStyle(name).marginRight) || 0);
  const notesW = notes ? width(notes) + endGap : 0;
  // The keys and words at the end, less the Notes key, whether it is drawn or not.
  const rest = [...(end?.children ?? [])].filter(e => e !== notes).reduce((sum, e, i) => sum + width(e) + (i ? endGap : 0), 0);
  const fixed = markW + width(row.querySelector(':scope>.un-t>.un-v')) + gap + rest;
  if (fixed + nameW + notesW <= room) return undefined;
  if (fixed + notesW <= room) return 'name';
  return 'notes';
}

/** Above the foot of the sidebar while a new version or a restart waits: one row the foot's height, lined up with it.
 *  At the left the mark and the version, or the one sentence of a failure; at the right Notes and the one key whose
 *  word says what pressing does, read with the version beside it; while it downloads or installs, how far it is. */
export function UpdateNotice() {
  const n = notice();
  const row = useRef<HTMLElement>(null);
  const [give, setGive] = useState<Give>(undefined);
  const shape = n ? n.mode + (n.mode === 'ready' ? (n.notes.trim() ? '+notes' : '') : n.mode === 'installing' ? n.label.replace(/\d+/g, '') : '') : '';
  useLayoutEffect(() => {
    const el = row.current;
    if (!el) return;
    const measure = () => setGive(measureNotice(el));
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    for (const part of el.querySelectorAll(':scope>.un-t>span,:scope>.un-end>*')) watch.observe(part);
    return () => watch.disconnect();
  }, [shape]);
  if (!n) return null;
  const version = (
    <span class="un-t">
      <span class="un-n">Align52</span>{n.version && <span class="un-v">{n.version}</span>}
    </span>
  );
  const section = (body: ComponentChildren, extra: Record<string, unknown> = {}) => (
    <section ref={row} class="side-update" aria-label="New version" data-give={give} {...extra}>
      <span class="un-m" aria-hidden="true"><BrandMark size={16} /></span>
      {body}
    </section>
  );
  switch (n.mode) {
    case 'ready':
      return section(<>
        {version}
        <span class="un-end">
          {n.notes.trim() && <span class="un-notes"><Hinted lines={[`Release notes for ${n.version}`, 'In Settings › General.']}>
            <Press rank="quiet" class="un-q" aria-label={`Notes. Release notes for ${n.version}, in Settings › General.`} onClick={() => openNotes(n.version)}>Notes</Press>
          </Hinted></span>}
          <Hinted lines={installs(n.version)}>
            <Press rank="primary" class="un-go" aria-label={`${installWord}. ${installs(n.version).join(' ')}`} onClick={install}>{installWord}</Press>
          </Hinted>
        </span>
      </>);
    case 'installing':
      // How far it is, as the host measures it: the share downloaded in figures and along a meter at the row's top, the
      // one Statistics draws for a limit (meter.tsx), standing still between readings. Without a measured share there
      // is no meter: nothing stands for a figure the host did not give. The host has no way to stop a download or an
      // install once begun, so the row offers none.
      return section(<>
        {n.percent != null && <LimitMeter here={n.percent} class="un-mt" />}
        {version}
        <span class="un-end" role="status">
          {n.percent != null ? <span class="un-say">Downloading <span class="un-pc">{n.percent}%</span></span> : <span class="un-say">{n.label}…</span>}
        </span>
      </>, { 'aria-busy': 'true' });
    case 'restart':
      return section(<>
        {version}
        <span class="un-end">
          <Hinted lines={restarts(n.version)}>
            <Press rank="primary" class="un-go" aria-label={`Restart. ${restarts(n.version).join(' ')}`} onClick={openRestart}>Restart</Press>
          </Hinted>
        </span>
      </>);
    case 'failed': {
      const again = n.operation === 'restart';
      const lines = again ? restarts(n.version) : installs(n.version);
      return section(<>
        <span class="un-fail" tabIndex={0} aria-label={[`${n.operationLabel} failed.`, n.why, n.details].filter(Boolean).join(' ')}>
          <Failed as="span" class="un-why">{`${n.operationLabel} failed.`}</Failed>
          <span class="foot-hint lines" aria-hidden="true"><b>{n.kind}</b>{[n.why, n.details, n.running && `This copy is Align52 ${n.running}.`].filter(Boolean).map(line => <span key={line as string}>{line}</span>)}</span>
        </span>
        <span class="un-end">
          <Hinted lines={lines}>
            <Press rank="primary" class="un-go" aria-label={'Try again. ' + lines.join(' ')} onClick={again ? openRestart : install}>Try again</Press>
          </Hinted>
        </span>
      </>);
    }
  }
}

const NAME = 'Check for new versions';

/** Switched on, Align52 asks at once: About is open. Off, it asks nothing more. */
const allow = (on: boolean) => {
  setPref({ id: 'update_checks', patch: on });
  if (on) void askUpdate(true, true);
};

/** About's row: the switch, where things stand in words, and the one thing to do now, as the sidebar's notice says it.
 *  Off, Check now asks once. */
export function UpdateRow({version}: {version?: string}) {
  const on = checks();
  const [notesVersion, showNotes] = useState(update.notesFor);
  useEffect(() => void askUpdate(checks()), []);
  useEffect(() => () => void (update.notesFor = ''), []);
  const u = update.now;
  useEffect(() => {
    if (u.state !== 'looking') return;
    // “Updates”. The host's check has a one-minute network timeout. Recover a
    // missed completion event without asking GitHub to check a second time.
    const poll = window.setInterval(() => { if (!document.hidden) void askUpdate(); }, 3000);
    const limit = window.setTimeout(() => {
      if (update.now.state === 'looking') heard({state:'failed',operation:'check',kind:'Check failed',details:'', version:null, why:'The update check did not return a result.'});
    }, 65000);
    return () => { clearInterval(poll); clearTimeout(limit); };
  }, [u.state]);
  const toggle = u.state !== 'off' && <Row name={NAME}><Switch on={on} name={NAME} set={allow} /></Row>;
  const now = <span class="to"><Action onClick={() => void askUpdate(true, true)}>Check for updates</Action></span>;
  const number = <span class="v mono">{version}</span>;
  function status() {
    const n = notice();
    if (n?.mode === 'restart') {
      return <Row name="Align52 version">{number}
        <span class="v">{n.version ? `Version ${n.version} is installed` : 'A new version is installed'}</span>
        <ActionKey type="button" class="btn" onClick={openRestart}>{restartLabel(n.version)}</ActionKey></Row>;
    }
    switch (u.state) {
      case 'off':
        return <Row name="Align52 version">{number}<span class="v">Updates unavailable in this copy</span></Row>;
      case 'unknown':
        return <Row name="Align52 version">{number}<span class="v">Not checked</span>{now}</Row>;
      case 'looking':
        return <Row name="Align52 version" hint={on ? `Align52 asks GitHub ${ASKS}, and installs one only when you say.` : 'Align52 asks GitHub this once, and installs a new version only when you say.'}>{number}<span class="v">Checking…</span></Row>;
      case 'current':
        return <Row name="Align52 version">{number}<span class="v">Up to date</span>{now}</Row>;
      case 'available':
        return (
          <Row name="Align52 version" hint={mac ? 'The restart waits for your word; your work keeps running while it installs.' : 'Align52 closes while it installs and opens again; your agents keep working.'}>
            {number}<span class="v">Version {u.version} is ready</span>
            <ActionKey rank="primary" type="button" class="btn" onClick={install}>Install Align52 {u.version}</ActionKey>
            {u.notes && <ActionKey type="button" class="disc" aria-expanded={notesVersion === u.version} onClick={() => showNotes(notesVersion === u.version ? '' : u.version)}><I n="chev" /><span>Release notes for {u.version}</span></ActionKey>}
            {u.notes && <SettingsFold open={notesVersion === u.version}><pre class="instr" tabIndex={0}>{u.notes}</pre></SettingsFold>}
          </Row>
        );
      case 'downloading':
        return <Row name="Align52 version">{number}<span class="v">Downloading version {u.version}{u.percent == null ? '…' : `, ${u.percent}%`}</span></Row>;
      case 'installing':
        return <Row name="Align52 version" hint={mac ? undefined : 'Align52 opens again by itself.'}>{number}<span class="v">Installing version {u.version}…</span></Row>;
      case 'installed':
        return <Row name="Align52 version">{number}<span class="v">Version {u.version} is installed</span>
          <ActionKey type="button" class="btn" onClick={openRestart}>{restartLabel(u.version)}</ActionKey></Row>;
      case 'restarting':
        return <Row name="Align52 version">{number}<span class="v">Restarting Align52…</span></Row>;
      case 'restart_failed':
        return <Row name="Align52 version" hint={u.details}>{number}<Failed as="span" class="v">{u.why}</Failed>
          <ActionKey type="button" class="btn" onClick={openRestart}>{restartLabel(u.version)}</ActionKey></Row>;
      case 'failed':
        return <Row name="Align52 version" hint={u.details}>{number}<Failed as="span" class="v">{u.why}</Failed>
          {u.version && u.operation !== 'check'
            ? <ActionKey rank="primary" type="button" class="btn" onClick={install}>Install Align52 {u.version}</ActionKey>
            : <ActionKey type="button" class="btn" onClick={() => void askUpdate(true, true)}>Check again</ActionKey>}</Row>;
    }
  }
  return <>{status()}{toggle}</>;
}
