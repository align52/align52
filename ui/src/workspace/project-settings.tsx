import { useEffect, useRef, useState } from 'preact/hooks';
import type { ProjectSettings as Options } from '../../../core/proto/protocol.ts';
import { Field, Key } from '../kit/index.ts';
import { call } from '../page.ts';
import { Choice, FailedRow, Row } from './form.tsx';

export function ProjectSettings({ project }: { project: string }) {
  const [options, set] = useState<Options | null>(null);
  const [command, commandIs] = useState(''),
    [address, addressIs] = useState('');
  const [error, say] = useState('');
  const [busy, wait] = useState(false);
  const pending = useRef(false);
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let here = true;
    void call('settings.project', { project_id: project }).then(
      (v) => {
        if (here) {
          set(v);
          commandIs(v.dev_command ?? '');
          addressIs(v.preview_address ?? '');
        }
      },
      (e: Error) => {
        if (here) say(e.message);
      },
    );
    return () => {
      here = false;
    };
  }, [project, attempt]);
  const change = async (patch: Partial<Options>) => {
    if (!options || pending.current) return;
    pending.current = true;
    wait(true);
    say('');
    try {
      const saved = await call('settings.project', { project_id: project, set: { ...options, ...patch } });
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
      {options && (
        <div class="project-settings" aria-busy={busy}>
          <Row name="Agents and the board">
            <Choice name="Agents and the board" value={options.board_level ?? (options.agents_md ? 'mention' : 'off')}
              all={[['off', 'Off'], ['mention', 'Mention'], ['remind', 'Remind']]}
              set={level => change({ board_level: level, agents_md: level !== 'off' })} />
          </Row>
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
        </div>
      )}
      {error && (
        <FailedRow
          keys={
            <button
              type="button"
              class="btn"
              onClick={() => {
                say('');
                retry(attempt + 1);
              }}
            >
              Read settings again
            </button>
          }
        >
          {error}
        </FailedRow>
      )}
    </>
  );
}
