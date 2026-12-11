import { Key as ActionKey } from '../kit/key.tsx';
// In-pane views for remote environments: first-connection rollout steps, SSH sign-in prompts,
// and the container-without-agent notice. Typed secrets stay strictly in an uncontrolled DOM input
// and are cleared the instant they are sent to host.environment_answer or cancelled.
import { useEffect, useRef, useState } from 'preact/hooks';
import type { EnvironmentPrompt } from '../client.ts';
import { Failed, Loading } from '../signs/index.tsx';
import { I } from '../ui.tsx';
import { EnvironmentMark } from './environment-mark.tsx';
import {
  type MissingAgentView,
  type RolloutView,
  envStore,
  environmentAddress,
  formatBytes,
  formatMachine,
  isContainerEnvironment,
  parseHostKeyLabel,
  rolloutErrorMessage,
} from './environments.ts';
import { answerEnvironmentPrompt, cancelEnvironment } from './environments-live.ts';
import { sandboxNetworkLabel } from './sandbox.ts';

function PaneHead({ target }: { target: string }) {
  const env = envStore.environmentById(target);
  if (!env) return null;
  const addr = env.sandbox && env.sandbox_image ? env.sandbox_image : environmentAddress(env, envStore.environments);
  return (
    <header class="rt-pane-head">
      <EnvironmentMark env={env} />
      <span class="rt-pane-name" title={env.name}>{env.name}</span>
      <span class="rt-pane-addr mono" title={addr}>{addr}</span>
      {env.sandbox && env.sandbox_network && <span class="sb-bar-net">{sandboxNetworkLabel(env.sandbox_network)}</span>}
    </header>
  );
}

/** First connection: four flat rows between hairlines in the pane where the session will appear. */
export function RolloutPane({
  rollout,
  onRetry,
  onChooseEnvironment,
}: {
  rollout: RolloutView;
  onRetry: () => void;
  onChooseEnvironment: () => void;
}) {
  const env = envStore.environmentById(rollout.target);
  if (!env) return null;
  const addr = environmentAddress(env, envStore.environments);
  const machine = formatMachine(rollout.os ?? env.machine?.os, rollout.arch ?? env.machine?.arch);
  const pushDetail = rollout.sent !== undefined && rollout.total !== undefined && rollout.sent < rollout.total
    ? `${formatBytes(rollout.sent)} / ${formatBytes(rollout.total)}`
    : rollout.total !== undefined
      ? formatBytes(rollout.total)
      : rollout.sent !== undefined
        ? formatBytes(rollout.sent)
        : '';

  const activeStep = rollout.phase === 'auth' ? 1
    : rollout.phase === 'probe' ? 2
    : rollout.phase === 'push' ? 3
    : rollout.phase === 'start' ? 4
    : 0;

  const firstDetail = env.sandbox && env.sandbox_image ? env.sandbox_image : addr;
  const stages: Array<{ num: string; name: string; detail: string; done: boolean; active: boolean }> = [
    { num: '01', name: env.sandbox ? 'Start sandbox' : 'Sign in', detail: firstDetail, done: rollout.done.auth, active: activeStep === 1 },
    { num: '02', name: `Probe ${env.name}`, detail: machine, done: rollout.done.probe, active: activeStep === 2 },
    { num: '03', name: 'Push Align52', detail: pushDetail, done: rollout.done.push, active: activeStep === 3 },
    { num: '04', name: 'Connected', detail: env.name, done: rollout.done.ready, active: activeStep === 4 },
  ];

  const connecting = rollout.phase !== 'ready' && rollout.phase !== 'failed';

  return (
    <section class="rt-pane" data-rollout={rollout.target} data-phase={rollout.phase} aria-label={`Connecting to ${env.name}`}>
      <PaneHead target={rollout.target} />
      {rollout.showSteps && (
        <div class="rt-stages" role="list" aria-label="Connection steps">
          {stages.map((s) => (
            <div key={s.num} class="rt-stage" role="listitem" data-done={s.done || undefined} data-active={s.active || undefined}>
              <span class="rt-num mono">{s.num}</span>
              <span class="rt-stage-name">{s.name}</span>
              <span class="rt-stage-detail mono" title={s.detail}>{s.detail}</span>
              <span class="rt-stage-mark" aria-hidden={!s.done && !s.active}>
                {s.done ? <I n="check" /> : s.active ? <Loading local label={s.name} /> : null}
              </span>
            </div>
          ))}
        </div>
      )}
      {connecting && (
        <div class="rt-pane-foot">
          <ActionKey rank="quiet"
            type="button"
            class="rt-quiet"
            onClick={() => void cancelEnvironment(rollout.target, rollout.attempt)}
          >
            Cancel connection
          </ActionKey>
        </div>
      )}
      {rollout.phase === 'failed' && (
        <div class="rt-fail-body">
          <Failed>{rolloutErrorMessage(env.name, rollout.code)}</Failed>
          <div class="rt-actions">
            <ActionKey rank="primary" type="button" class="key" onClick={onRetry}>Connect to {env.name} again</ActionKey>
            <ActionKey type="button" class="btn" onClick={onChooseEnvironment}>Choose environment</ActionKey>
          </div>
        </div>
      )}
    </section>
  );
}

/** Sign-in challenge in the pane: password, key passphrase, one-time code, or unknown host key.
 *  Secrets stay solely inside the uncontrolled DOM input and are erased immediately on submit, cancel, or unmount. */
export function SignInPane({ prompt }: { prompt: EnvironmentPrompt }) {
  const env = envStore.environmentById(prompt.target);
  const inputRef = useRef<HTMLInputElement>(null);
  const trustRef = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    setBusy(false);
    setError('');
    if (prompt.kind === 'host_key') trustRef.current?.focus({ preventScroll: true });
    else inputRef.current?.focus({ preventScroll: true });
    return () => {
      if (inputRef.current) inputRef.current.value = '';
    };
  }, [prompt.prompt, prompt.kind]);

  if (!env) return null;

  const inputId = `rt-signin-${prompt.prompt}`;

  const send = async (answer: string | null) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await answerEnvironmentPrompt(prompt, answer);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  const onSubmit = (e: Event) => {
    e.preventDefault();
    if (prompt.kind === 'host_key') {
      void send('yes');
      return;
    }
    const input = inputRef.current;
    const secret = input ? input.value : '';
    // Erase from DOM immediately before crossing the bridge.
    if (input) input.value = '';
    void send(secret);
  };

  const onCancel = () => {
    if (inputRef.current) inputRef.current.value = '';
    void send(null);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onCancel();
    }
  };

  if (prompt.kind === 'host_key') {
    const { heading, fingerprint } = parseHostKeyLabel(prompt);
    return (
      <section class="rt-pane rt-prompt" data-signin={prompt.kind} data-target={prompt.target} aria-label={`Sign in to ${env.name}`} onKeyDown={onKeyDown}>
        <PaneHead target={prompt.target} />
        <div class="rt-prompt-body">
          <div class="rt-prompt-label">{heading}</div>
          <div class="rt-finger mono" tabIndex={0}>{fingerprint}</div>
          <p class="rt-meaning">Accepting saves this key for future connections to {env.name}.</p>
          {error && <Failed class="rt-prompt-err">{error}</Failed>}
          <div class="rt-actions">
            <ActionKey rank="primary" ref={trustRef} type="button" class="key" disabled={busy} onClick={() => void send('yes')}>
              Trust {env.name} and connect
            </ActionKey>
            <ActionKey rank="quiet" type="button" class="rt-quiet" disabled={busy} onClick={onCancel}>
              Cancel sign-in
            </ActionKey>
          </div>
        </div>
      </section>
    );
  }

  const account = /^([^@\s]+)@[^\s]+['’]s password:\s*$/i.exec(prompt.label)?.[1];
  const keyPath = /^Enter passphrase for key '([^'\r\n]+)':\s*$/.exec(prompt.label)?.[1];
  const label = prompt.kind === 'password' && account ? `Password for ${account}`
    : prompt.kind === 'passphrase' && keyPath ? `Passphrase for ${keyPath.split(/[\\/]/).pop()}`
    : prompt.label;
  const commitLabel = prompt.kind === 'passphrase' && keyPath
    ? `Unlock key and connect to ${env.name}`
    : `Connect to ${env.name}`;

  return (
    <section class="rt-pane rt-prompt" data-signin={prompt.kind} data-target={prompt.target} aria-label={`Sign in to ${env.name}`} onKeyDown={onKeyDown}>
      <PaneHead target={prompt.target} />
      <form class="rt-prompt-body" onSubmit={onSubmit}>
        <label class="rt-prompt-label" htmlFor={inputId} title={label}>{label}</label>
        <input id={inputId} ref={inputRef} class="rt-prompt-input" type="password"
          autocomplete={prompt.kind === 'challenge' ? 'one-time-code' : 'off'}
          spellcheck={false} disabled={busy} />
        {error && <Failed class="rt-prompt-err">{error}</Failed>}
        <div class="rt-actions">
          <ActionKey rank="primary" type="submit" class="key" disabled={busy}>{commitLabel}</ActionKey>
          <ActionKey rank="quiet" type="button" class="rt-quiet" disabled={busy} onClick={onCancel}>Cancel sign-in</ActionKey>
        </div>
      </form>
    </section>
  );
}

/** Container or remote environment without an installed agent: said at the session with its two actions. */
export function MissingAgentPane({
  info,
  onOpenShell,
  onChooseEnvironment,
}: {
  info: MissingAgentView;
  onOpenShell: () => void;
  onChooseEnvironment: () => void;
}) {
  const env = envStore.environmentById(info.target);
  if (!env) return null;
  const note = isContainerEnvironment(env)
    ? 'Align52 leaves the container unchanged.'
    : `Align52 leaves ${env.name} unchanged.`;
  return (
    <section class="rt-pane rt-missing" data-missing-agent={info.target} aria-label={`No agent installed in ${env.name}`}>
      <EnvironmentMark env={env} size={24} />
      <div class="rt-missing-body">
        <div class="rt-missing-title">No agent installed in {env.name}</div>
        <div class="rt-missing-sub">{note}</div>
        <div class="rt-actions">
          <ActionKey rank="primary" type="button" class="key" onClick={onOpenShell}>Open shell in {env.name}</ActionKey>
          <ActionKey type="button" class="btn" onClick={onChooseEnvironment}>Choose environment</ActionKey>
        </div>
      </div>
    </section>
  );
}
