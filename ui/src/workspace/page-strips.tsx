// Pages a program on an environment asks for (design/agent-setup/NOTES.md §6): the host decides whether each opens
// (host/src/targets/pages.rs) and says so in `environment_page`; this shows it at the foot of the session's pane and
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
import { FootStrip } from './strip.tsx';
import { Strips, pageStrip, stopped, stripKey, type PageSaid, type PageStrip } from './strips.ts';

export const pageStrips = new Strips<PageStrip>();
pageStrips.onchange = () => redraw();

let wired = false;
export function wirePageStrips() {
  if (wired) return;
  wired = true;
  void listen<PageSaid>('environment_page', ({ payload }) => {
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

/** The session's row was chosen: its page question shows again. */
export const reopenPage = (target: string, terminal: string) => pageStrips.reopen(stripKey(target, terminal));
/** Whether a page question waits in the session: the quiet sign on its row. */
export const pageWaits = (target: string, terminal: string) => pageStrips.waits(stripKey(target, terminal));

/** The page strip due at the foot of `terminal`'s pane, as one of the pane's foot lines (strips.ts `footLine`). */
export function pageFootLine(terminal: string): { key: string; waits: boolean } | undefined {
  const key = stripKey(tabTargetOf(terminal), terminal);
  const shown = pageStrips.shown(key);
  return shown && { key: `page:${key}:${shown.value.ask ?? shown.value.title}`, waits: shown.asks };
}

/** The page strip at the foot of `terminal`'s pane, if one shows. */
export function PageStripAt({ terminal }: { terminal: string }) {
  const key = stripKey(tabTargetOf(terminal), terminal);
  const shown = pageStrips.shown(key);
  if (!shown) return null;
  const s = shown.value;
  const done = () => pageStrips.drop(key);
  const stop = s.stop;
  const keys = <>
    {s.ask && <ActionKey type="button" title={s.keyHint ?? `Opens ${s.host} in the browser on this computer.${s.said?.withheld ? ' Its answer does not reach the sandbox.' : ''}`}
      onClick={() => void call('host.environment_page_open', { ask: s.ask! }).then(({ paste }) => {
        // Opened, and its sign-in's answer has to be pasted, or goes into the sandbox that asked: the strip says so in the
        // question's place.
        const opened = s.said && (paste || s.said.signin) && pageStrip({ ...s.said, kind: 'opened', paste });
        if (paste && s.said && !s.said.offline && !s.said.keyed) signInPastes(s.said.target, s.said.terminal);
        if (opened) pageStrips.tell(key, opened, opened.keep);
        else done();
      }, (e: unknown) => (done(), fail(e)))}>{s.key ?? 'Open in my browser'}</ActionKey>}
    {s.address && <ActionKey type="button" title="Copies the address, so you can open it yourself."
      onClick={() => void navigator.clipboard.writeText(s.address!).catch(fail)}>Copy address</ActionKey>}
    {stop && <ActionKey rank="quiet" type="button" title={`Pages from ${stop.environment} then wait in their session until you open them. Settings › Agents turns this back on.`}
      onClick={() => void call('host.environment_pages_set', { target: stop.target, open: false }).then(() => pageStrips.tell(key, stopped(stop.environment)), fail)}>
      Stop opening pages from {stop.environment}
    </ActionKey>}
  </>;
  return <FootStrip tone={s.tone} title={s.title} sub={s.sub} keys={keys} onClose={shown.asks || s.keep ? () => pageStrips.close(key) : undefined}
    closeHint={shown.asks ? 'Close without opening the page. The sign on the session’s row brings this back.' : 'Close. The page stays open in your browser.'} />;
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
