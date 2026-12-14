// The line at the foot of a session's pane whose agent is not signed in on its environment: the offer to sign it in,
// the sign-in while it runs, that it is signed in (which leaves by itself), or why it is not. The words and the states
// are agent-signin.ts's (`signInStrip`); the look is the shared foot strip (strip.tsx), as the mockup's `askStrip`
// (design/agent-setup, `viewStep`, "Not signed in").
import { Key } from '../kit/key.tsx';
import { signInStrip, signInWords, type SignInRun } from './agent-signin.ts';
import { FootStrip } from './strip.tsx';

export function SignInStrip({ run, name, env, onSignIn, onStop, onClose }: {
  run: Pick<SignInRun, 'phase' | 'pastes'> | undefined; name: string; env: string; onSignIn: () => void; onStop: () => void; onClose: () => void;
}) {
  const s = signInStrip(run, name, env);
  const keys = s.keys.map((k) => k === 'stop'
    ? <Key key={k} rank="quiet" title={signInWords.stopHint(name)} onClick={onStop}>{signInWords.stop}</Key>
    : <Key key={k} rank="primary" title={signInWords.keyHint(name, env)} onClick={onSignIn}>{k === 'again' ? signInWords.again(env) : signInWords.key(env)}</Key>);
  // One line each, never wrapped: the whole sentence of where the sign-in is kept is the key's hint.
  return <FootStrip tone={s.tone} title={s.title} sub={s.sub} keys={keys}
    onClose={s.closes ? onClose : undefined} closeHint={signInWords.closeHint(name, env)} />;
}
