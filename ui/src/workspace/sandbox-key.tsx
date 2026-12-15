// The key for sandboxes in Settings › Agents, and its line at the foot of a sandbox's pane (sandbox-key.ts). The key is
// only ever written, to this computer's own core by its name: once kept, all that shows is that one is, and the way to\n// remove it.
import { useEffect, useState } from 'preact/hooks';
import { LOCAL_TARGET } from '../client.ts';
import { Key as ActionKey } from '../kit/key.tsx';
import { records, redraw, sentence, serves } from './model.ts';
import { pageClient, pageLive } from './target-pages.ts';
import { Failed } from '../signs/index.tsx';
import { KEYS_KEPT } from '../system.ts';
import { Row } from './form.tsx';
import { FootStrip } from './strip.tsx';
import { KEEP, NAME, PROVIDER, REMOVE, ROW, heardKept, keyCore, keyHint, keyKept, keyStrips } from './sandbox-key.ts';

keyStrips.onchange = () => redraw();
// The person typed: the line, which only tells, leaves (terminal.ts).
if (typeof addEventListener !== 'undefined') addEventListener('align52-typed', () => keyStrips.dropWhere(() => true));

const said = (e: unknown) => sentence(e instanceof Error ? e.message : String(e));

// The key's calls go to this computer's own core by its name, whichever core the window shows: an environment's core
// never gets the key, nor is asked about it.
const local = () => keyCore(pageClient, pageLive, LOCAL_TARGET);
const away = () => Promise.reject(new Error('This computer’s settings are still loading.'));
const stored = () => local()?.call('sandbox_key.stored', { provider: PROVIDER }).then((v) => (heardKept(v), v)) ?? away();
const keepKey = (key: string) => local()?.call('sandbox_key.keep', { provider: PROVIDER, key }) ?? away();
const removeKey = () => local()?.call('sandbox_key.remove', { provider: PROVIDER }) ?? away();

/** Whether a key for sandboxes is kept on this computer, asked of its own core while sk holds. Unknown counts as
 *  not kept: the host, which decides, reads the store itself. */
export function useKeyKept(ask: boolean): boolean {
  const [kept, keep] = useState(keyKept);
  useEffect(() => {
    if (!ask) return;
    let current = true;
    void stored().then((v) => current && keep(v), () => {});
    return () => { current = false; };
  }, [ask]);
  return ask && kept;
}

/** The row: shown only while the window shows this computer, whose core alone keeps such a key. */
export function SandboxKeyRow() {
  const here = records.activeTarget === LOCAL_TARGET && serves('sandbox_key.stored');
  const [kept, keep] = useState<boolean>();
  const [draft, setDraft] = useState('');
  const [err, say] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!here) return;
    let current = true;
    void stored().then((v) => current && keep(v), (e) => current && say(said(e)));
    return () => { current = false; };
  }, [here]);
  if (!here || (kept === undefined && !err)) return null;
  const act = (work: () => Promise<unknown>, after: boolean) => {
    setBusy(true);
    void work().then(() => (keep(after), heardKept(after), setDraft(''), say('')), (e) => say(said(e))).finally(() => setBusy(false));
  };
  const store = () => {
    const key = draft.trim();
    if (key) act(() => keepKey(key), true);
  };
  return <>
    <h3>In sandboxes</h3>
    <Row name={ROW} hint={keyHint(!!kept)}>
      {kept ? <>
        <span class="v">{KEYS_KEPT}</span>
        <ActionKey type="button" class="btn" disabled={busy} onClick={() => act(removeKey, false)}>{REMOVE}</ActionKey>
      </> : <>
        <input class="text" type="password" aria-label={NAME} autocomplete="off" spellcheck={false} maxLength={512} placeholder="Key"
          value={draft} disabled={busy} onInput={(e) => (say(''), setDraft(e.currentTarget.value))}
          onKeyDown={(e) => e.key === 'Enter' && !e.isComposing && (e.preventDefault(), store())} />
        <ActionKey type="button" class="btn" disabled={busy || !draft.trim()} onClick={store}>{KEEP}</ActionKey>
      </>}
      {err && <Failed as="span" class="v">{err}</Failed>}
    </Row>
  </>;
}

/** The line at the foot of a sandbox's pane whose agent uses the kept key. */
export function KeyThroughStripAt({ target }: { target: string }) {
  const shown = keyStrips.shown(target);
  if (!shown) return null;
  return <FootStrip tone="done" title={shown.value.title} sub={shown.value.sub} />;
}
