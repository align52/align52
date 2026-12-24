import type { ComponentType } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { CellAction, CellOutput, PageCell } from '../../../../../core/proto/protocol.ts';
import { CodeOutput, Field, Key, Row, RowList } from '../../../kit/index.ts';
import { failedRunStill, cellResult, language, notebook, renderRunStill, type Cell, type RunPageData } from './still.ts';
import { StillFrame } from '../../still-frame.tsx';

export interface LiveReactProps {
  document: string;
  onOpened?: () => void;
  onSnapshot: (stillMarkup: string) => void;
  onError: (message: string) => void;
}
export interface RunFormProps extends RunPageData {
  view?: string;
  runReason?: string;
  pending?: boolean;
  onRan?: () => void;
  project: string;
  projectName: string;
  name: string;
  version: string;
  call: (request: PageCell) => Promise<CellOutput | null>;
  LiveFrame: ComponentType<LiveReactProps>;
}

// A large notebook may contain more cells than the connection's pending-call
// limit. Initial reads use a queue. A click always has its own immediate call.
let reads: Promise<void> = Promise.resolve();
function useOutput(page: RunFormProps, cell: number | null, enabled: boolean) {
  const [output, setOutput] = useState<CellOutput | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(true);
  const sequence = useRef(0);
  const owned = useRef<string | null>(null);
  const request = (action: CellAction) => page.call({ project_id: page.project, name: page.name, version: page.version, cell, action });
  function act(action: CellAction) {
    const turn = ++sequence.current;
    if (action.kind !== 'read' && action.kind !== 'watch') setBusy(true);
    setError('');
    const invoke = async () => {
      if (sequence.current !== turn) return;
      try {
        const next = await request(action);
        if (action.kind === 'run' || action.kind === 'run_notebook') page.onRan?.();
        if ((action.kind === 'run' || action.kind === 'run_notebook') && next?.state === 'running') {
          if (sequence.current !== turn) {
            void request({ kind: 'stop', run: next.run }).catch(() => {});
            return;
          }
          owned.current = next.run;
        }
        if (sequence.current !== turn) return;
        if (next?.state !== 'running') owned.current = null;
        setOutput(next);
        if (next?.state === 'running') queueMicrotask(() => {
          if (sequence.current === turn) act({ kind: 'watch', run: next.run, after: next.sequence });
        });
      } catch (e) {
        if (sequence.current === turn) setError(e instanceof Error ? e.message : String(e));
      } finally {
        if (sequence.current === turn) setBusy(false);
      }
    };
    if (action.kind === 'read') reads = reads.then(invoke);
    else void invoke();
  }
  useEffect(() => {
    if (enabled) act({ kind: 'read' });
    else setBusy(false);
    return () => {
      ++sequence.current;
      if (owned.current) void request({ kind: 'stop', run: owned.current }).catch(() => {});
      owned.current = null;
    };
  }, [page.project, page.name, page.version, cell, enabled]);
  return { output, error, busy, act };
}

function CellView({ page, cell, index }: { page: RunFormProps; cell: Cell; index: number | null }) {
  const code = cell.kind === 'code';
  const { output, error, busy, act } = useOutput(page, index, code);
  const [chosen, setDatabase] = useState<string | undefined>(undefined);
  const database = chosen ?? output?.database ?? '';
  const sql = index === null && language(page.file) === 'SQLite';
  const label = index === null ? language(page.file) || page.file : 'Cell ' + (index + 1);
  const running = output?.state === 'running';
  const noun = index === null ? 'this cell' : 'cell ' + (index + 1);
  const words = (running ? 'Stop ' : 'Run ') + noun + ' in ' + page.projectName;
  return (
    <section aria-label={label}>
      <RowList label={label}>
        <Row
          label={label}
          note={index === null ? page.file : cell.kind}
          value={
            code ? (
              <Key title={page.runReason} data-run-hint={page.runReason} data-asks-run={!running && page.pending || undefined}
                disabled={busy || (sql && !running && !database.trim())}
                onClick={() =>
                  running
                    ? act({ kind: 'stop', run: output.run })
                    : index !== null && page.view
                      ? act({ kind: 'run_notebook', view: page.view })
                      : act({ kind: 'run', database: sql ? database.trim() : null })
                }
              >
                {words}
              </Key>
            ) : undefined
          }
        />
      </RowList>
      {sql && (
        <Field hint="SQLite file in project" value={database} onInput={setDatabase} disabled={running} />
      )}
      {error && <p role="alert">{error}</p>}
      <CodeOutput title={label + ' content'} {...cellResult(cell, output, index !== null)} />
    </section>
  );
}

function ReactView({ page }: { page: RunFormProps }) {
  const { output, error, busy, act } = useOutput(page, null, true);
  const [doc, setDoc] = useState('');
  const [failure, setFailure] = useState('');
  const [compiling, setCompiling] = useState(false);
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);
  const start = async () => {
    setFailure('');
    setCompiling(true);
    try {
      const { compileReactPage } = await import('./react.ts');
      const html = compileReactPage(page.file, page.bytes);
      if (mounted.current) setDoc(html);
    } catch (e) { if (mounted.current) setFailure(e instanceof Error ? e.message : String(e)); }
    finally { if (mounted.current) setCompiling(false); }
  };
  return <section aria-label="React preview">
    <RowList label="React preview"><Row label="React" note={page.file} value={<Key title={page.runReason} data-run-hint={page.runReason} data-asks-run={!doc && page.pending || undefined} disabled={compiling || (!doc && busy)}
      onClick={doc ? () => setDoc('') : start}>{doc ? 'Return to still' : 'Run preview in ' + page.projectName}</Key>} /></RowList>
    {error && <p role="alert">{error}</p>}
    {doc ? <page.LiveFrame document={doc} onOpened={page.onRan}
      onError={message => { setDoc(''); setFailure(message); }}
      onSnapshot={markup => act({ kind: 'save_preview', markup })} /> :
      <StillFrame title="React still" markup={failure ? failedRunStill(page, failure) : renderRunStill(page, [output])} />}
  </section>;
}

function Contents({ page }: { page: RunFormProps }) {
  const cells = useMemo(() => {
    if (page.form === 'notebook') {
      try {
        return notebook(page.bytes);
      } catch {
        return null;
      }
    }
    return [{ kind: 'code', source: new TextDecoder().decode(page.bytes), outputs: [] }];
  }, [page.bytes, page.form]);
  if (page.form === 'jsx') return <ReactView page={page} />;
  if (!cells) return <StillFrame title={page.file} markup={renderRunStill(page)} />;
  if (!cells.length) return <p>This notebook has no cells.</p>;
  if (page.form === 'notebook') return <Notebook page={page} cells={cells} />;
  return <CellView page={page} cell={cells[0]!} index={null} />;
}

function Notebook({ page, cells }: { page: RunFormProps; cells: Cell[] }) {
  const [view, setView] = useState(() => crypto.randomUUID());
  const [started, setStarted] = useState(false);
  const [notice, setNotice] = useState('');
  const close = () =>
    page.call({
      project_id: page.project,
      name: page.name,
      version: page.version,
      cell: null,
      action: { kind: 'close_notebook', view },
    });
  useEffect(
    () => () => {
      void close().catch(() => {});
    },
    [view],
  );
  const opened = {
    ...page,
    view,
    call: (request: PageCell) => {
      if (request.action.kind === 'run_notebook') {
        setNotice('');
        setStarted(true);
      }
      return page.call(request);
    },
  };
  return (
    <>
      {started && (
        <Key
          rank="quiet"
          onClick={() => {
            setStarted(false);
            setNotice('Notebook kernel stopped.');
            setView(crypto.randomUUID());
          }}
        >
          Return to still
        </Key>
      )}
      {notice && <p role="status">{notice}</p>}
      {cells.map((cell, i) => (
        <CellView key={view + i} page={opened} cell={cell} index={i} />
      ))}
    </>
  );
}

export function RunForm(page: RunFormProps) {
  return <Contents key={JSON.stringify([page.project, page.name, page.version])} page={page} />;
}
