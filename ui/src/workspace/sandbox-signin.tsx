// The sign-ins agents keep for sandboxes in Settings › Agents, and their notice on a sandbox's tab
// (sandbox-signin.ts). Only that a sign-in is kept is ever heard, never what it holds.
import { useEffect, useState } from 'preact/hooks';
import { Key as ActionKey } from '../kit/key.tsx';
import { redraw, sentence } from './model.ts';
import { Failed } from '../signs/index.tsx';
import { Row } from './form.tsx';
import { SIGNIN_KEPT, SIGNIN_REMOVE, signInHint, signInRow, signInRows, signInStrips, type KeptSignIn } from './sandbox-signin.ts';
import { call } from '../page.ts';

signInStrips.onchange = () => redraw();
// The person typed: the line, which only tells, leaves (terminal.ts).
if (typeof addEventListener !== 'undefined') addEventListener('align52-typed', () => signInStrips.dropWhere(() => true));

const said = (e: unknown) => sentence(e instanceof Error ? e.message : String(e));

/** The heading and its rows: shown when an agent keeps a sign-in for sandboxes. */
export function SandboxSignInRows() {
  const signIns = useKeptSignIns();
  if (!signIns.length) return null;
  return <>
    <h3>In sandboxes</h3>
    {signInRows(signIns).map((k) => <SignInRow key={k.agent} kept={k} />)}
  </>;
}

/** The places agents keep their own sign-in in for sandboxes, asked of the host when Settings shows; none when it
 *  cannot say. Only that they exist is ever heard. */
function useKeptSignIns(): KeptSignIn[] {
  const [kept, keep] = useState<KeptSignIn[]>([]);
  useEffect(() => {
    let current = true;
    void call('host.sandbox_signins', {}).then((v) => current && Array.isArray(v?.kept) && keep(v.kept), () => {});
    const gone = (e: Event) => current && keep((k) => k.filter((o) => o.agent !== (e as CustomEvent<string>).detail));
    addEventListener(SIGNIN_GONE, gone);
    return () => { current = false; removeEventListener(SIGNIN_GONE, gone); };
  }, []);
  return kept;
}

const SIGNIN_GONE = 'align52-signin-removed';

/** One agent's kept sign-in: the fact, and the key that removes it from sandboxes; its hint says what that does and
 *  does not do. A sandbox that is open keeps it: the host refuses, and its sentence shows beside the key. */
function SignInRow({ kept }: { kept: KeptSignIn }) {
  const [err, say] = useState('');
  const [busy, setBusy] = useState(false);
  const remove = () => {
    setBusy(true);
    void call('host.sandbox_signin_remove', { agent: kept.agent })
      .then(() => dispatchEvent(new CustomEvent(SIGNIN_GONE, { detail: kept.agent })), (e) => say(said(e)))
      .finally(() => setBusy(false));
  };
  // A refusal takes the fact's place, so the row stays one row.
  return <Row name={signInRow(kept.name)} hint={signInHint(kept)}>
    {err ? <Failed as="span" class="v">{err}</Failed> : <span class="v">{SIGNIN_KEPT}</span>}
    <ActionKey type="button" class="btn" disabled={busy} onClick={remove}>{SIGNIN_REMOVE}</ActionKey>
  </Row>;
}

/** The kept-sign-in notice currently due for sandbox `target`, if one shows. */
export function keptSignInNoticeAt(target: string) {
  const shown = signInStrips.shown(target);
  return shown ? { key: target, line: shown.value } : undefined;
}
