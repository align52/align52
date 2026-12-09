import { I } from '../ui.tsx';
import { changedFileCount } from './board/model.ts';
import './pane.css';
import { nextFrame } from '../frame.ts';
import { enableTextStillScroll, suppressDuplicateTitle } from './forms/text/frame.ts';
import { PointableStill, type StillProps } from './person/pointable-still.tsx';
import { piecesForStill } from './person/piece.ts';
import { Key, PageFrame, PageTabFrame, type PageSection } from '../kit/index.ts';
import { agentName } from '../page.ts';
import { PersonGive, SUPPORTED_AGENTS, createWorkspacePromptBridge, toGiveSessions } from './person/index.ts';
import { pageAddress as qualifiedAddress } from './board/model.ts';
import { listen } from '@tauri-apps/api/event';
import { RunForm, loadRunPicture, type LiveReactProps } from './forms/run/index.ts';
import { isRunForm } from './forms/run/still.ts';
import { invoke } from '@tauri-apps/api/core';
import { liveDocument } from './live.ts';
import { liveSurfaceObscured, watchLiveSurfaceVisibility } from './live-surface.ts';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { BoardPage, PageContent } from '../../../core/proto/protocol.ts';
import { client, fail, records, runs, ui } from '../workspace/model.ts';
import { fitSketchPaper, paint, renderPage, shell, embedCompanions } from './display.ts';

type SurfaceAction =
  | { kind: 'open'; document: string; bounds: DOMRect; preview?: boolean; visible?: boolean }
  | { kind: 'server'; address: string; bounds: DOMRect; visible?: boolean }
  | { kind: 'move'; bounds: DOMRect }
  | { kind: 'visible'; visible: boolean }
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
      doc = target.ownerDocument,
      run = crypto.randomUUID();
    let unsubscribe: (() => void) | undefined;
    let active = true,
      opened = false,
      visible = !liveSurfaceObscured(doc);
    const resize = () => {
      if (!opened || !active || !visible) return;
      const bounds = target.getBoundingClientRect();
      if (bounds.width < 1 || bounds.height < 1) return;
      void surface(run, { kind: 'move', bounds }).catch(fail);
    };
    const fail = (e: unknown) => {
      if (active) callbacks.current.onError(String(e));
    };
    const stopOverlayWatch = watchLiveSurfaceVisibility(doc, (next) => {
      visible = next;
      if (!opened || !active) return;
      void surface(run, { kind: 'visible', visible }).catch(fail);
      if (visible) resize();
    });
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
        visible = !liveSurfaceObscured(doc);
        await surface(run, server ? {kind:'server', address:document, bounds:target.getBoundingClientRect(), visible} : {
          kind: 'open',
          document,
          preview: !!callbacks.current.onSnapshot,
          bounds: target.getBoundingClientRect(),
          visible,
        });
      })
      .catch(fail);
    return () => {
      active = false;
      child.current = '';
      unsubscribe?.();
      stopOverlayWatch();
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
  title,
  suppressTitle,
  disclosure,
  textStill,
  pointable,
  sketch,
  running,
  stop,
  prepare,
  jumpTo,
  onSections,
  onActivePiece,
  onEscape,
}: {
  markup: string;
  title?: string;
  suppressTitle?: boolean;
  disclosure: boolean;
  textStill?: boolean;
  pointable?: Omit<StillProps, 'markup'>;
  sketch?: boolean;
  running:boolean; stop:()=>void;
  prepare?: () => Promise<string>;
  jumpTo?: { piece: string; seq: number };
  onSections?: (sections: PageSection[]) => void;
  onActivePiece?: (piece: string | undefined) => void;
  onEscape?: () => void;
}) {
  const iframe = useRef<HTMLIFrameElement>(null);
  const [error, setError] = useState('');
  useEffect(() => { if (running) setError(''); }, [running]);

  useEffect(() => {
    const frame = iframe.current;
    if (!textStill || !frame || running) return;
    const sync = nextFrame(() => {
      if (frame.contentDocument?.body) enableTextStillScroll(frame.contentDocument);
    });
    const observer = new ResizeObserver(sync);
    observer.observe(frame);
    return () => { sync.cancel(); observer.disconnect(); };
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
        <PointableStill
          {...pointable}
          title={title}
          suppressTitle={suppressTitle}
          markup={markup}
          disclosure={disclosure}
          textStill={textStill}
          sketch={sketch}
          jumpTo={jumpTo}
          onSections={onSections}
          onActivePiece={onActivePiece}
          onEscape={onEscape}
        />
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
              if (textStill) {
                if (suppressTitle && title) suppressDuplicateTitle(doc, title);
                enableTextStillScroll(doc);
              }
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

export function OpenedPage({
  project, projectName, name: opened, page, selected, onPoint, close,
  tab = false, onArea, onSend, onCopy, onEscape,
}: {
  project: string;
  projectName: string;
  name: string;
  page?: BoardPage;
  selected?: string;
  onPoint?: (address: string) => void;
  close?: () => void;
  /** Render the quiet one-line workspace-tab header (the tab owns title, maker mark, and close). */
  tab?: boolean;
  onArea?: (area: string) => void;
  onSend?: (address: string) => void;
  onCopy?: (address: string) => void | Promise<void>;
  onEscape?: () => void;
}) {
  const [liveVersion, run] = useState('');
  const [sections, setSections] = useState<PageSection[]>([]);
  const [activePiece, setActivePiece] = useState<string>();
  const [jumpTo, setJumpTo] = useState<{ piece: string; seq: number }>();
  const jumpSeq = useRef(0);
  const closeKey = !tab && close && (
    <Key rank="quiet" cap="esc" aria-label="Close page" onClick={close}>Close page</Key>
  );
  const [display, setDisplay] = useState<Awaited<ReturnType<typeof readPage>>>();
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    setDisplay(undefined);
    setSections([]);
    setActivePiece(undefined);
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
  const stillPieces = useMemo(() => (page ? piecesForStill(page, opened) : undefined), [page, opened]);
  if (error) return <div class="page-opened page-opened-state">{closeKey}<p role="alert">{error}</p></div>;
  if (!display || !page || !stillPieces || display.version !== page.version) return <div class="page-opened page-opened-state">{closeKey}</div>;
  const liveKey = opened + display.version;
  const running = liveVersion === liveKey;
  const when = new Date(page.time);
  const baseAddress = qualifiedAddress(page);
  const openedPiece = opened.startsWith(baseAddress + '/') ? opened.slice(baseAddress.length + 1) : undefined;
  const pointedPiece = selected && selected.startsWith(baseAddress + '/') ? selected.slice(baseAddress.length + 1) : undefined;
  const copyAddress = selected && selected.startsWith(baseAddress) ? selected : opened;
  const shownPiece = openedPiece ?? pointedPiece ?? activePiece;
  const pointable = onPoint ? { ...stillPieces, form: display.form, selected, onPoint } : undefined;
  const runKey = display.prepare && (
    <Key icon={<I n="play" />} onClick={() => run(running ? '' : liveKey)}>
      {running ? 'Return to still' : 'Run page'}
    </Key>
  );
  const sendKey = onSend && (
    <Key rank="quiet" icon={<I n="arrow" />} onClick={() => onSend(copyAddress)}>Send to agent</Key>
  );
  const content = display.run && client.offers('pages.cell') ? (
    <div class="page-run-form">
      <RunForm {...display.run} project={project} projectName={projectName} name={opened} version={display.version}
        call={args => client.call('pages.cell', args)} LiveFrame={ReactLive} />
    </div>
  ) : (
    <div class="page-document">
      <Frame
        running={running}
        stop={() => run('')}
        key={display.version + opened}
        title={display.title}
        suppressTitle={!tab}
        markup={display.markup}
        textStill={display.textStill}
        sketch={page.maker.agent === 'you' && display.form === 'svg'}
        pointable={pointable}
        disclosure={display.disclosure}
        prepare={display.prepare}
        jumpTo={jumpTo}
        onSections={tab && !running ? setSections : undefined}
        onActivePiece={tab && !running ? setActivePiece : undefined}
        onEscape={onEscape}
      />
    </div>
  );
  const sharedFacts = {
    fileCount: changedFileCount(page),
    changed: page.described_files_changed,
    title: display.title,
    state: (display.state === 'idea_bin' ? 'bin' : display.state) as 'draft' | 'truth' | 'bin',
    by: page.maker.agent === 'you' ? 'You' : agentName(page.maker.agent),
    date: when.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }),
    dateTime: when.toISOString(),
    onCopy,
  };
  return (
    <div class="page-opened">
      {tab ? (
        <PageTabFrame
          {...sharedFacts}
          name={copyAddress}
          pageAddress={baseAddress}
          area={page.area}
          piece={running ? openedPiece : shownPiece}
          sections={running ? [] : sections}
          onArea={onArea}
          onJump={(piece) => setJumpTo({ piece, seq: ++jumpSeq.current })}
          actions={(runKey || sendKey) ? <>{runKey}{sendKey}</> : undefined}
        >
          {content}
        </PageTabFrame>
      ) : (
        <PageFrame
          {...sharedFacts}
          name={opened}
          maker={page.maker.agent}
          actions={<>{runKey}{closeKey}</>}
        >
          {content}
        </PageFrame>
      )}
    </div>
  );
}

/** Workspace tab view for a board page: quiet breadcrumb head, full-pane surface, piece bar, Send dialog, and Escape-to-close. */
export function PageTabView({
  project, projectName, address, page, focused = true, onOpenPage, onArea, onClose, onRefreshRun,
}: {
  project: string;
  projectName: string;
  address: string;
  page?: BoardPage;
  focused?: boolean;
  onOpenPage?: (address: string) => void;
  onArea?: (area: string) => void;
  onClose?: () => void;
  onRefreshRun?: (page: BoardPage) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [selected, select] = useState(address);
  const [compose, sendTo] = useState('');
  const bridge = useMemo(() => createWorkspacePromptBridge(project), [project]);
  useEffect(() => { select(address); }, [address]);
  useEffect(() => () => {
    if (page && onRefreshRun && isRunForm(page.form, page.files[0]?.name ?? '')) onRefreshRun(page);
  }, [page?.version, onRefreshRun]);
  useLayoutEffect(() => {
    if (!focused || !onClose) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (document.querySelector('dialog[open], [role=dialog], [data-picker]:popover-open')) return;
      const active = document.activeElement as Element | null;
      if (active?.closest('input, textarea, select, [contenteditable], [role=textbox], .xterm')) return;
      const myPane = root.current?.closest('.pane');
      const activePane = active?.closest('.pane');
      if (myPane && activePane && myPane !== activePane) return;
      e.preventDefault();
      onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [focused, onClose]);

  const base = page ? qualifiedAddress(page) : address;
  const pointedPiece = Boolean(page && selected && selected !== address && selected.startsWith(base + '/'));
  return (
    <div ref={root} class="page-tab-view" role="tabpanel" aria-label={page?.title ?? address}>
      <OpenedPage
        key={JSON.stringify([address, page?.version ?? ''])}
        tab
        project={project}
        projectName={projectName}
        name={address}
        page={page}
        selected={selected}
        onPoint={select}
        onArea={onArea}
        onSend={sendTo}
        onCopy={(text) => bridge.writeClipboard(text).catch((e) => fail(String(e)))}
        onEscape={focused ? onClose : undefined}
      />
      {pointedPiece && (
        <div class="page-piece-bar">
          <div class="kit-selection" role="group" aria-label="Piece actions">
            {onOpenPage && <Key onClick={() => onOpenPage(selected)}>Open piece</Key>}
            <Key onClick={() => sendTo(selected)}>Send to agent</Key>
            <Key rank="quiet" onClick={() => void bridge.writeClipboard(selected).catch((e) => fail(String(e)))}>Copy name</Key>
          </div>
        </div>
      )}
      {compose && (
        <PersonGive
          project={project}
          name={compose}
          title={page && compose === base ? page.title : undefined}
          bridge={bridge}
          close={() => sendTo('')}
          sessions={toGiveSessions(project, records.sessions.values(), records.terminals, records.thoughts, ui.stopping, {
            thing: page,
            agents: records.agents,
          })}
          agents={SUPPORTED_AGENTS.filter((a) => runs(records.agents.get(a.id))).map((a) => a.id)}
        />
      )}
    </div>
  );
}
