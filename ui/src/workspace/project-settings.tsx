import { Key as ActionKey } from '../kit/key.tsx';
import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { ProjectSettings as Options } from '../../../core/proto/protocol.ts';
import { Field, Key } from '../kit/index.ts';
import { pageClient } from './target-pages.ts';
import { Choice, FailedRow, Row } from './form.tsx';

export function useProjectOptions(project: string, target: string, live: boolean) {
  const peer = live ? pageClient(target) : undefined;
  const [options, set] = useState<Options | null>(null);
  const [error, say] = useState('');
  const [busy, wait] = useState(false);
  const pending = useRef(false);
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let here = true;
    set(null);
    say('');
    if (!peer?.offers('settings.project')) return;
    void peer.call('settings.project', { project_id: project }).then(
      (v) => {
        if (here) {
          set(v);
        }
      },
      (e: Error) => {
        if (here) say(e.message);
      },
    );
    return () => {
      here = false;
    };
  }, [project, peer, attempt]);
  return { options, set, peer, error, say, busy, wait, pending, retry: () => retry(n => n + 1) };
}

export function ProjectSettings({ project, state, children }: {
  project: string; state: ReturnType<typeof useProjectOptions>; children: ComponentChildren;
}) {
  const { options, set, peer, error, say, busy, wait, pending, retry } = state;
  const [command, commandIs] = useState(options?.dev_command ?? '');
  const [address, addressIs] = useState(options?.preview_address ?? '');
  useEffect(() => {
    commandIs(options?.dev_command ?? '');
    addressIs(options?.preview_address ?? '');
  }, [options?.dev_command, options?.preview_address]);
  const change = async (patch: Partial<Options>) => {
    if (!peer || !options || pending.current) return;
    pending.current = true;
    wait(true);
    say('');
    try {
      const saved = await peer.call('settings.project', { project_id: project, set: { ...options, ...patch } });
      set(saved);
      if ('dev_command' in patch) {
        commandIs(saved.dev_command ?? '');
        addressIs(saved.preview_address ?? '');
      }
    } catch (e) {
      say(e instanceof Error ? e.message : String(e));
    } finally {
      pending.current = false;
      wait(false);
    }
  };
  return (
    <>
      <div class="project-settings" aria-busy={busy}>
        {options && <Row name="Agents and the board">
          <Choice name="Agents and the board" value={options.board_level ?? (options.agents_md ? 'mention' : 'off')}
            all={[['off', 'Off'], ['mention', 'Mention'], ['remind', 'Remind']]}
            set={level => change({ board_level: level, agents_md: level !== 'off' })} />
        </Row>}
        {children}
        {options && <>
          <Row name="Dev server command">
            <Field hint="Dev server command" value={command} onInput={commandIs} disabled={busy} />
          </Row>
          <Row name="Fixed preview address">
            <Field hint="Fixed preview address" value={address} onInput={addressIs} disabled={busy} />
          </Row>
          {(command !== (options.dev_command ?? '') || address !== (options.preview_address ?? '')) && (
            <Key onClick={() => change({ dev_command: command, preview_address: address })} disabled={busy}>
              Save dev server settings
            </Key>
          )}
        </>}
      </div>
      {error && (
        <FailedRow
          keys={
            <ActionKey
              type="button"
              class="btn"
              onClick={() => {
                say('');
                retry();
              }}
            >
              Read settings again
            </ActionKey>
          }
        >
          {error}
        </FailedRow>
      )}
    </>
  );
}
