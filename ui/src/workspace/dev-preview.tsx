import { I } from '../ui.tsx';
import { createContext, type ComponentChildren } from 'preact';
import { useContext, useEffect, useMemo, useState } from 'preact/hooks';
import type { DevPreview } from '../../../core/proto/protocol.ts';
import { Key, PreviewPane, PreviewSplit, ListRow, Name, RowList } from '../kit/index.ts';
import { LiveSurface } from '../pages/pane.tsx';
import { offersPageBoard, subscribeBoard } from '../pages/board/wire.ts';
import { uuid7 } from '../client.ts';
import { takeWindowRequest } from '../capture.tsx';
import { call, dismiss, fail, newTerminal, projectWindow, records, ui } from './model.ts';

const PreviewContext = createContext<{
  info?: DevPreview | null;
  address: string;
  open: (address: string) => void;
  close: () => void;
}>({ address: '', open: () => {}, close: () => {} });
export const useDevPreview = () => useContext(PreviewContext);

export function PreviewWorkspace({ project, children }: { project: string; children: ComponentChildren }) {
  const [info, setInfo] = useState<DevPreview | null>();
  const [selection, select] = useState<{ address: string; gone: boolean } | null>(null);
  const address = selection?.address ?? '';
  const [revision, reload] = useState(0);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!offersPageBoard() || records.projects.get(project)?.kind !== 'folder') return;
    const update = (value: DevPreview | null | undefined) => {
      setInfo(value);
      select((current) =>
        current && !current.gone && !value?.servers.some((s) => s.address === current.address)
          ? { ...current, gone: true }
          : current,
      );
    };
    return subscribeBoard(project, {
      onSnapshot: (s) => update(s.preview),
      onError: (e) => {
        update(null);
        fail(e);
      },
    });
  }, [project]);
  const close = () => select(null);
  const open = (address: string) => {
    setError('');
    select({ address, gone: false });
  };
  const active = selection && !selection.gone;
  const prepare = useMemo(() => async () => address, [address]);
  const retry = () => {
    setError('');
    reload((n) => n + 1);
  };
  const pane = address && (
    <PreviewPane
      address={address}
      close={close}
      reload={active ? retry : undefined}
      copy={async (text) => {
        await call('host.clipboard', { text });
      }}
      browse={active ? () => void call('host.open', { target: address }).catch(fail) : undefined}
    >
      {!active ? (
        <p role="status">{address} no longer answers.</p>
      ) : error ? (
        <p role="alert">{error}</p>
      ) : (
        !ui.sheet && <LiveSurface server reload={revision} prepare={prepare} onError={setError} />
      )}
    </PreviewPane>
  );
  return (
    <PreviewContext.Provider value={{ info, address, open, close }}>
      <PreviewSplit pane={pane}>{children}</PreviewSplit>
    </PreviewContext.Provider>
  );
}

export function ServerRows({ terminal }: { terminal: string }) {
  const preview = useDevPreview();
  const servers = preview.info?.servers.filter((s) => s.terminal === terminal);
  return servers?.length ? (
    <RowList label="Dev servers">
      {servers.map((s) => (
        <ListRow key={s.address}><div class="kit-terminal-row"><span>Dev server</span>
          <Name name={s.address} copyLabel="Copy server address" onCopy={text=>call('host.clipboard',{text}).then(()=>{})}/>
          <Key icon={<I n="view"/>} onClick={() => preview.open(s.address)}>Open preview</Key></div></ListRow>
      ))}
    </RowList>
  ) : null;
}

export function startDevServer(project: string, argv: string[]) {
  if (projectWindow || ui.out.has(project)) {
    const id = uuid7(),
      key = 'align52.devStart.' + id,
      at = 'start-dev-server:' + id;
    localStorage.setItem(key, JSON.stringify({ project, argv }));
    const dest = ui.out.has(project)
      ? call('host.window', { do: 'front', project, at })
      : call('host.show', { surface: 'workspace', at });
    void dest.catch((e) => {
      localStorage.removeItem(key);
      fail(e);
    });
  } else {
    if (ui.sheet) dismiss();
    newTerminal(project, { argv, title: 'Dev server' });
  }
}

// The board hands its click to the visible terminal window over the same
// single-use focus route as a new session.
export async function receiveDevStart(id: string) {
  if (!/^[a-f0-9-]{36}$/i.test(id)) return;
  const { project, argv } = await takeWindowRequest<{ project: string; argv: string[] }>(
    'align52.devStart.' + id,
  );
  if (records.projects.get(project)?.open) startDevServer(project, argv);
}
