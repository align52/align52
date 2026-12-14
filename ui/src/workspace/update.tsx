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
import { useEffect, useState } from 'preact/hooks';
import { getVersion } from '@tauri-apps/api/app';
import type { HostUpdate } from '../client.ts';
import { Key as Press } from '../kit/key.tsx';
import { BrandMark, I } from '../ui.tsx';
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

/** Above the foot of the sidebar while a new version or a restart waits: the version row, and one key. The foot stays
 *  where it is under it (sidebar.tsx SidebarFoot). */
export function UpdateNotice() {
  const n = notice();
  if (!n) return null;
  const head = (end?: ComponentChildren) => (
    <div class="un-h">
      <span class="un-m" aria-hidden="true"><BrandMark size={16} /></span>
      <span class="un-n">Align52</span>{n.version && <>{' '}<span class="un-v">{n.version}</span></>}{end}
    </div>
  );
  switch (n.mode) {
    case 'ready':
      return (
        <section class="side-update" aria-label="New version">
          {head(n.notes.trim() && <span class="un-notes"><Press trailing={<I n="chev"/>} title={`Release notes for ${n.version}`} onClick={() => openNotes(n.version)}>Notes</Press></span>)}
          <div class="un-keys"><Press rank="primary" onClick={install}>{`Install Align52 ${n.version}`}</Press></div>
        </section>
      );
    case 'installing':
      return (
        <section class="side-update" aria-label="New version" aria-busy="true">
          {n.percent != null && <i class="un-bar" style={{ width: `${n.percent}%` }} />}
          {head(<span class="un-end">{n.label}</span>)}
        </section>
      );
    case 'restart':
      return (
        <section class="side-update" aria-label="New version">
          {head()}
          <div class="un-keys"><Press rank="primary" onClick={openRestart}>{restartLabel(n.version)}</Press></div>
        </section>
      );
    case 'failed': {
      const again = n.operation === 'restart';
      return (
        <section class="side-update failed" aria-label="New version">
          {head()}
          <div class="un-kvs">
            <div class="un-kv"><span>{n.operationLabel}</span><span class="un-fail" title={[n.why, n.details].filter(Boolean).join('\n')}>{n.kind}</span></div>
            {n.running && <div class="un-kv"><span>Running</span><span class="un-t">{n.running}</span></div>}
          </div>
          <div class="un-keys">
            <Press rank="primary" onClick={again ? openRestart : install}>{again ? restartLabel(n.version) : `Install Align52 ${n.version}`}</Press>
          </div>
        </section>
      );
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
            {u.notes && notesVersion === u.version && <pre class="instr" tabIndex={0}>{u.notes}</pre>}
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
