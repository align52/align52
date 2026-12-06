import { I } from '../ui.tsx';
import { changedFileCount } from './board/model.ts';
import './pane.css';
import { enableTextStillScroll } from './forms/text/frame.ts';
import { PointableStill, type StillProps } from './person/pointable-still.tsx';
import { piecesForStill } from './person/piece.ts';
import { Key, PageFrame } from '../kit/index.ts';
import { agentName } from '../page.ts';
import { listen } from '@tauri-apps/api/event';
import { RunForm, loadRunPicture, type LiveReactProps } from './forms/run/index.ts';
import { invoke } from '@tauri-apps/api/core';
import { liveDocument } from './live.ts';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { BoardPage, PageContent, PageIndex } from '../../../core/proto/protocol.ts';
import { client } from '../workspace/model.ts';
import { fitSketchPaper, paint, renderPage, shell, embedCompanions } from './display.ts';

type SurfaceAction =
  | { kind: 'open'; document: string; bounds: DOMRect; preview?: boolean }
  | { kind: 'server'; address: string; bounds: DOMRect }
  | { kind: 'move'; bounds: DOMRect }
  | { kind: 'close' | 'reload' };
let surfaceQueue: Promise<unknown> = Promise.resolve();
function surface(run: string, action: SurfaceAction) {
  const next = surfaceQueue.then(() => invoke('page_surface', { run, action }));
  surfaceQueue = next.catch(() => {});
  return next;
}

export function LiveSurface({
  server = false, reload = 0,
  prepare,
  onError,
  onSnapshot,
}: {
  server?: boolean; reload?: number;
  prepare: () => Promise<string>;
  onError: (message: string) => void;
  onSnapshot?: (value: string) => void;
}) {
  const slot = useRef<HTMLDivElement>(null);
  const child = useRef('');
  const previous = useRef(reload);
  useEffect(() => {
    if (previous.current !== reload && child.current) void surface(child.current,{kind:'reload'}).catch(e=>callbacks.current.onError(String(e)));
    previous.current = reload;
  },[reload]);
  const callbacks = useRef({ onSnapshot, onError });
  callbacks.current = { onSnapshot, onError };
  useEffect(() => {
    if (!slot.current) return;
    const target = slot.current,
      run = crypto.randomUUID();
    let unsubscribe: (() => void) | undefined;
    let active = true,
      opened = false;
    const resize = () => {
      if (opened && active)
        void surface(run, { kind: 'move', bounds: target.getBoundingClientRect() }).catch(fail);
    };
    const fail = (e: unknown) => {
      if (active) callbacks.current.onError(String(e));
    };
    const observer = new ResizeObserver(resize);
    observer.observe(target);
    window.addEventListener('resize', resize);
    window.addEventListener('scroll', resize, true);
    void prepare()
      .then(async (document) => {
        if (callbacks.current.onSnapshot) {
          const stop = await listen<{ kind: 'error' | 'snapshot'; value: string }>(
            'page-preview-' + run,
            (e) => {
              if (!active) return;
              if (e.payload.kind === 'error') callbacks.current.onError(e.payload.value);
              else callbacks.current.onSnapshot?.(e.payload.value);
            },
          );
          if (!active) {
            stop();
            return;
          }
          unsubscribe = stop;
        }
        if (!active) return;
        opened = true;
        child.current = run;
        await surface(run, server ? {kind:'server', address:document, bounds:target.getBoundingClientRect()} : {
          kind: 'open',
          document,
          preview: !!callbacks.current.onSnapshot,
          bounds: target.getBoundingClientRect(),
        });
      })
      .catch(fail);
    return () => {
      active = false;
      child.current = '';
      unsubscribe?.();
      observer.disconnect();
      window.removeEventListener('resize', resize);
      window.removeEventListener('scroll', resize, true);
      if (opened) void surface(run, { kind: 'close' }).catch(() => {});
    };
  }, [prepare, server]);
  return <div ref={slot} class="page-live-surface" aria-label={server ? "Running dev server" : "Running page"} />;
}

function ReactLive(props: LiveReactProps) {
  const prepare = useMemo(
    () => () => liveDocument(props.document, [], async () => new Uint8Array()),
    [props.document],
  );
  return <LiveSurface prepare={prepare} onError={props.onError} onSnapshot={props.onSnapshot} />;
}

function Frame({
  markup,
  disclosure,
  textStill,
  pointable,
  sketch,
  running,
  stop,
  prepare,
}: {
  markup: string;
  disclosure: boolean;
  textStill?: boolean;
  pointable?: Omit<StillProps, 'markup'>;
  sketch?: boolean;
  running:boolean; stop:()=>void;
  prepare?: () => Promise<string>;
}) {
  const iframe = useRef<HTMLIFrameElement>(null);
  const [error, setError] = useState('');
  useEffect(() => { if (running) setError(''); }, [running]);

  useEffect(() => {
    const frame = iframe.current;
    if (!textStill || !frame || running) return;
    const observer = new ResizeObserver(() => { if (frame.contentDocument) enableTextStillScroll(frame.contentDocument); });
    observer.observe(frame);
    return () => observer.disconnect();
  }, [textStill, running]);
  return (
    <>
      {error && <p role="alert">{error}</p>}
      {running && prepare ? (
        <LiveSurface
          prepare={prepare!}
          onError={(message) => {
            setError(message);
            stop();
          }}
        />
      ) : pointable ? (
        <PointableStill {...pointable} markup={markup} disclosure={disclosure} textStill={textStill} sketch={sketch} />
      ) : (
        <iframe
          ref={iframe}
          title="Page content"
          sandbox="allow-same-origin"
          referrerPolicy="no-referrer"
          srcDoc={shell}
          data-mode="still"
          onLoad={() => {
            const doc = iframe.current?.contentDocument;
            if (doc?.body) {
              paint(doc, markup, false, disclosure);
              if (sketch) fitSketchPaper(doc);
              if (textStill) enableTextStillScroll(doc);
            }
          }}
        />
      )}
    </>
  );
}

export async function readFile(project: string, name: string, version?: string, file?: string) {
  const chunks: Uint8Array[] = [];
  let offset = 0,
    size = 0;
  let part: PageContent;
  do {
    part = await client.call('pages.content', { project_id: project, name, offset, version, file });
    const bytes = Uint8Array.from(part.bytes);
    chunks.push(bytes);
    size += bytes.length;
    version = part.version;
    offset = part.next ?? 0;
  } while (offset);
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.length;
  }
  return { part, bytes };
}

export async function readPage(project: string, name: string, page?: BoardPage, primary?: Awaited<ReturnType<typeof readFile>>) {
  const parent = page && [page.area, page.name].filter(Boolean).join('/');
  const piece = page?.pieces.find(
    (p) => p.name === (name === parent ? page.selected : name.slice((parent?.length ?? 0) + 1)),
  );
  const source = piece?.source;
  const definition =
    source?.selector && ['openapi', 'sql', 'prisma', 'dbml', 'mermaid', 'dot'].includes(source.form) ? source : undefined;
  const { part, bytes: projection } = primary ?? await readFile(project, name, page?.version);
  const bytes =
    definition && part.form === definition.form
      ? (await readFile(project, name, part.version, definition.file.name)).bytes
      : projection;
  const picture = page
    ? await loadRunPicture(project, page, name, (args) => client.call('pages.content', args))
    : undefined;
  const rendered = await renderPage(
    piece && part.form === 'text' && (source?.form ?? page?.form) !== 'text' ? 'plain' : part.form,
    part.file,
    bytes,
    definition?.selector ?? undefined,
    picture,
  );
  const original = rendered.markup;
  const runnable = ['html', 'svg'].includes(part.form);
  const files =
    page && !page.selected && name === [page.area, page.name].filter(Boolean).join('/')
      ? page.files.slice(1).map((f) => f.name)
      : [];
  const cache = new Map<string, Uint8Array>();
  const read = async (file: string) => {
    const bytes = cache.get(file) ?? (await readFile(project, name, part.version, file)).bytes;
    cache.set(file, bytes);
    return bytes;
  };
  const markup = runnable && files.length ? await embedCompanions(original, files, read) : original;
  return {
    form: part.form,
    run: rendered.run ? { form: part.form, file: part.file, bytes, picture } : undefined,
    disclosure: rendered.disclosure,
    textStill: rendered.textStill,
    version: part.version,
    title: part.title,
    state: part.state,
    markup,
    prepare: runnable ? () => liveDocument(original, files, read) : undefined,
  };
}

export function OpenedPage({ project, projectName, name: opened, page, selected, onPoint, close }: {
  project: string;
  projectName: string;
  name: string;
  page?: BoardPage;
  selected?: string;
  onPoint?: (address: string) => void;
  close?:()=>void;
}) {
  const [liveVersion, run] = useState('');
  const closeKey = close && <Key rank="quiet" cap="esc" aria-label="Close page" onClick={close}>Close page</Key>;
  const [display, setDisplay] = useState<Awaited<ReturnType<typeof readPage>>>();
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    setDisplay(undefined);
    setError('');
    if (opened)
      void readPage(project, opened, page).then(
        (value) => {
          if (active) setDisplay(value);
        },
        (e) => {
          if (active) setError(e.message ?? String(e));
        },
      );
    return () => {
      active = false;
    };
  }, [project, opened, page?.version]);
  if (error) return <>{closeKey}<p role="alert">{error}</p></>;
  if (!display || !page || display.version !== page.version) return <>{closeKey}</>;
  const liveKey = opened + display.version;
  const running = liveVersion === liveKey;
  const when = new Date(page.time);
  const pointable = onPoint ? { ...piecesForStill(page, opened), form: display.form, selected, onPoint } : undefined;
  return <div class="page-opened">
    <PageFrame fileCount={changedFileCount(page)} actions={<>{display.prepare && <Key icon={<I n="play"/>} onClick={()=>run(running ? '' : liveKey)}>{running ? 'Return to still' : 'Run page'}</Key>}{closeKey}</>} changed={page.described_files_changed} title={display.title} name={opened}
      state={display.state === 'idea_bin' ? 'bin' : display.state}
      maker={page.maker.agent} by={page.maker.agent === 'you' ? 'You' : agentName(page.maker.agent)}
      date={when.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} dateTime={when.toISOString()}>
      {display.run && client.offers('pages.cell') ? (
        <div class="page-run-form">
          <RunForm {...display.run} project={project} projectName={projectName} name={opened} version={display.version}
            call={args => client.call('pages.cell', args)} LiveFrame={ReactLive} />
        </div>
      ) : (
        <div class="page-document">
          <Frame running={running} stop={()=>run('')} key={display.version + opened} markup={display.markup} textStill={display.textStill}
            sketch={page.maker.agent === 'you' && display.form === 'svg'} pointable={pointable}
            disclosure={display.disclosure} prepare={display.prepare} />
        </div>
      )}
    </PageFrame>
  </div>;
}
