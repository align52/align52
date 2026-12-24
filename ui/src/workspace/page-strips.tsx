// Pages a program on an environment asks for (design/agent-setup/NOTES.md §6): the host decides whether each opens
// (host/src/targets/pages.rs) and says so in `environment_page`; this keeps the notice for the session's tab key and
// tells the host which session is in front. An address is never logged here either.
import { listen } from '@tauri-apps/api/event';
import { useEffect, useState } from 'preact/hooks';
import type { EnvironmentPages } from '../client.ts';
import { Key as ActionKey } from '../kit/key.tsx';
import { Failed } from '../signs/index.tsx';
import { tabTargetOf } from './environments-live.ts';
import { envStore } from './environments.ts';
import { Row, Switch } from './form.tsx';
import { call, current, fail, redraw, signInPastes, ui } from './model.ts';
import { Strips, pageStrip, stopped, stripKey, type PageSaid, type PageStrip } from './strips.ts';
import { ownsPage } from './sandbox-signin-menu.ts';

export const pageStrips = new Strips<PageStrip>();
pageStrips.onchange = () => redraw();

let wired = false;
export function wirePageStrips() {
  if (wired) return;
  wired = true;
  void listen<PageSaid>('environment_page', ({ payload }) => {
    // The sign-in the New session menu runs in a sandbox: the menu says its states (sandbox-signin-menu.ts).
    if (ownsPage(payload)) return;
    // Opened from another window: its question is answered here too.
    if (payload.kind === 'settled') return pageStrips.dropWhere((s) => !!payload.ask && s.ask === payload.ask);
    // A key ended this sign-in's wait, whether or not its own page then opened: its line no longer says its page answers it.
    if (payload.kind === 'released') return signInPastes(payload.target, payload.terminal);
    if (payload.kind === 'opened' && payload.paste) signInPastes(payload.target, payload.terminal);
    const strip = pageStrip(payload);
    if (!strip) return;
    const key = stripKey(payload.target, payload.terminal);
    if (strip.ask) pageStrips.ask(key, strip);
    else pageStrips.tell(key, strip, strip.keep);
  });
  // The person typed in a session: what only tells there leaves (terminal.ts).
  addEventListener('align52-typed', (event) => {
    const id = (event as CustomEvent<string>).detail;
    pageStrips.typed(stripKey(tabTargetOf(id), id));
  });
}

/** The session in front of this window, as the host's rule needs it: the selected pane's terminal, none while a sheet
 *  covers it. Said when it changes. */
let front = '';
export function tellFront() {
  const id = ui.sheet ? undefined : current()?.id;
  const target = id ? tabTargetOf(id) : undefined;
  const said = id && target ? stripKey(target, id) : '';
  if (said === front) return;
  front = said;
  void call('host.environment_front', id && target ? { target, terminal: id } : {}).catch(() => { front = ''; });
}

/** The session's row was chosen: its page question shows again on its tab. */
export const reopenPage = (target: string, terminal: string) => pageStrips.reopen(stripKey(target, terminal));
/** Whether a page question waits in the session, shown or closed. */
export const pageWaits = (target: string, terminal: string) => pageStrips.waits(stripKey(target, terminal));
/** The waiting page question for the session, even when closed to its sidebar row. */
export const waitingPage = (target: string, terminal: string) => pageStrips.waiting(stripKey(target, terminal));

/** The page notice currently due on `terminal`'s tab, if one shows. */
export function pageNoticeAt(terminal: string, target = tabTargetOf(terminal)) {
  const key = stripKey(target, terminal);
  const shown = pageStrips.shown(key);
  return shown ? { key, ...shown } : undefined;
}

/** Opens the waiting page in the browser on this computer and updates its notice with the host's reply.
 *  Resolves to true when a follow-up notice (paste code or sign-in confirmation) replaces the question. */
export function openWaitingPage(key: string, s: PageStrip): Promise<boolean> {
  if (!s.ask) return Promise.resolve(false);
  const done = () => pageStrips.drop(key);
  return call('host.environment_page_open', { ask: s.ask }).then(({ paste }) => {
    // Opened, and its sign-in's answer has to be pasted, or goes into the sandbox that asked: the notice says so in the
    // question's place.
    const opened = s.said && (paste || s.said.signin) && pageStrip({ ...s.said, kind: 'opened', paste });
    if (paste && s.said && !s.said.offline) signInPastes(s.said.target, s.said.terminal);
    if (opened) {
      pageStrips.tell(key, opened, opened.keep);
      return true;
    }
    done();
    return false;
  }, (e: unknown) => {
    done();
    fail(e);
    return false;
  });
}

/** Switches off automatic page opens for `target` and replaces the notice with where to turn it back on. */
export function stopEnvironmentPages(key: string, target: string, environment: string) {
  void call('host.environment_pages_set', { target, open: false }).then(() => pageStrips.tell(key, stopped(environment)), fail);
}

const PAGES = 'Open pages from environments in my browser';

/** Settings › Agents › On environments: the one switch, and the environments “Stop opening pages from …” was chosen
 *  for, each with the way back. */
export function PagesSetting() {
  const [pages, keep] = useState<EnvironmentPages>();
  const [said, say] = useState('');
  useEffect(() => {
    let live = true;
    void call('host.environment_pages', {}).then((p) => live && keep(p), () => live && say('Align52 could not read this setting.'));
    const gone = listen<EnvironmentPages>('environment_pages_changed', ({ payload }) => keep(payload));
    return () => { live = false; void gone.then((stop) => stop()); };
  }, []);
  const set = (args: { on?: boolean; target?: string; open?: boolean }) =>
    void call('host.environment_pages_set', args).then((p) => (keep(p), say('')), (e: unknown) => say(e instanceof Error ? e.message : String(e)));
  const err = said && <Failed as="span" class="v">{said}</Failed>;
  if (!pages) return <Row name={PAGES}>{err}</Row>;
  return <>
    <Row name={PAGES} hint="When a program you run there asks for a browser, as it would on this computer.">
      <Switch on={pages.on} name={PAGES} set={(on) => set({ on })} />{err}
    </Row>
    {pages.on && pages.off.map((target) => {
      const name = envStore.environmentById(target)?.name ?? 'A removed environment';
      return <Row key={target} name={`Pages from ${name}`} hint={`You chose Stop opening pages from ${name}: its pages wait in their session until you open them.`}>
        <ActionKey type="button" class="btn" onClick={() => set({ target, open: true })}>Let them open by themselves</ActionKey>
      </Row>;
    })}
  </>;
}
