import { pageBytes } from '../bridge.ts';
import { readPage as sharedPage } from './board/wire.ts';
import { usePublication } from './publication.tsx';
import { useRunReceipt } from './run-receipt.tsx';
import { I } from '../ui.tsx';
import { changedFileCount, toKitState } from './board/model.ts';
import './pane.css';
import { nextFrame } from '../frame.ts';
import { enableTextStillScroll, suppressDuplicateTitle } from './forms/text/frame.ts';
import { PointableStill, RemarkQuote, type StillAnswerHandlers, type StillProps } from './person/pointable-still.tsx';
import { piecesForStill } from './person/piece.ts';
import { Field, Key, PageFrame, PageTabFrame, type PageSection } from '../kit/index.ts';
import { agentName } from '../page.ts';
import { PersonGive, SUPPORTED_AGENTS, createWorkspacePromptBridge, toGiveSessions } from './person/index.ts';
import {
  answersSupported,
  computeTally,
  editPageAnswer,
  fetchAnswerSketch,
  pieceDisplayName,
  uploadAndAttachSketch,
  watchPageAnswer,
} from './person/answers.ts';
import { capturePartBackdrop, type CapturedBackdrop } from './person/backdrop.ts';
import { PartSketchDialog } from './person/part-sketch-dialog.tsx';
import { pageAddress as qualifiedAddress } from './board/model.ts';
import { RunForm, loadRunPicture, type LiveReactProps } from './forms/run/index.ts';
import { isRunForm } from './forms/run/still.ts';
import { liveDocument } from './live.ts';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { BoardPage, PageAnswer } from '../../../core/proto/protocol.ts';
import { client, fail, records, runs, ui } from '../workspace/model.ts';
import { fitSketchPaper, paint, renderPage, shell, embedCompanions } from './display.ts';

export { LiveSurface } from './native-surface.tsx';
import { LiveSurface } from './native-surface.tsx';

function ReactLive(props: LiveReactProps) {
  const prepare = useMemo(
    () => () => liveDocument(props.document, [], async () => new Uint8Array()),
    [props.document],
  );
  return <LiveSurface prepare={prepare} onError={props.onError} onSnapshot={props.onSnapshot} onOpened={props.onOpened} />;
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
  prepare, onOpened,
  jumpTo,
  onDocument,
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
  running: boolean;
  stop: () => void;
  prepare?: () => Promise<string>;
  onOpened?: () => void;
  jumpTo?: { piece: string; seq: number };
  onDocument?: (doc: Document | null) => void;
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
          prepare={prepare!} onOpened={onOpened}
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
          onDocument={onDocument}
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
            onDocument?.(doc ?? null);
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

export function readFile(project: string, name: string, version?: string, file?: string, companions: string[] = [], signal?: AbortSignal) {
  return pageBytes(client, {project_id: project, name, offset: 0, version, file}, companions, signal);
}

/** Older indexes and piece projections carry no capability bit. Inspect inert markup. */
function markupCanRun(markup: string) {
  const template = document.createElement('template');
  template.innerHTML = markup;
  const root = template.content;
  return Array.from(root.querySelectorAll('script')).some(script => {
    const type = (script.getAttribute('type') ?? '').split(';')[0]!.trim().toLowerCase();
    return ['', 'module', 'application/javascript', 'text/javascript', 'text/ecmascript', 'application/ecmascript'].includes(type) &&
      !!(script.textContent?.trim() || script.getAttribute('src') || script.getAttribute('href') || script.getAttribute('xlink:href'));
  }) || !!root.querySelector('svg animate, svg animateMotion, svg animateTransform, svg set') ||
    Array.from(root.querySelectorAll('*')).some(el => Array.from(el.attributes).some(a => a.name.startsWith('on') && a.name in el && a.value.trim()));
}

export async function readPage(project: string, name: string, page?: BoardPage, primary?: Awaited<ReturnType<typeof readFile>>, signal?: AbortSignal) {
  const parent = page && [page.area, page.name].filter(Boolean).join('/');
  const piece = page?.pieces.find(
    (p) => p.name === (name === parent ? page.selected : name.slice((parent?.length ?? 0) + 1)),
  );
  const source = piece?.source;
  const definition =
    source?.selector && ['openapi', 'sql', 'prisma', 'dbml', 'mermaid', 'dot'].includes(source.form) ? source : undefined;
  const files =
    page && !page.selected && name === [page.area, page.name].filter(Boolean).join('/')
      ? page.files.slice(1).map((f) => f.name)
      : [];
  const companions = page && ['html','svg'].includes(page.form) && files.length <= 256 ? files : [];
  const { part, bytes: projection, cache } = primary ?? await readFile(project, name, page?.version, undefined, companions, signal);
  const bytes =
    definition && part.form === definition.form
      ? (await readFile(project, name, part.version, definition.file.name, [], signal)).bytes
      : projection;
  const picture = page
    ? await loadRunPicture(project, page, name, async args => {
        const {part, bytes} = await pageBytes(client, args, [], signal);
        return {...part, bytes: Array.from(bytes)};
      })
    : undefined;
  const rendered = await renderPage(
    piece && part.form === 'text' && (source?.form ?? page?.form) !== 'text' ? 'plain' : part.form,
    part.file,
    bytes,
    definition?.selector ?? undefined,
    picture,
  );
  const original = rendered.markup;
  const markupPage = ['html', 'svg'].includes(part.form);
  const whole = page && !page.selected && name === qualifiedAddress(page);
  // Tiles only need the inert picture. Defer the second parse of a legacy
  // document until someone actually needs to know whether it can run.
  let runnable = !markupPage ? false : whole ? page.runnable : undefined;
  const prepare = () => liveDocument(original, files, read);
  const read = async (file: string, stop?: AbortSignal) => {
    const bytes = cache.get(file) ?? (await readFile(project, name, part.version, file, [], stop)).bytes;
    cache.set(file, bytes);
    return bytes;
  };
  const markup = markupPage && files.length ? await embedCompanions(original, files, file => read(file, signal)) : original;
  return {
    form: part.form,
    run: rendered.run ? { form: part.form, file: part.file, bytes, picture } : undefined,
    disclosure: rendered.disclosure,
    textStill: rendered.textStill,
    version: part.version,
    title: part.title,
    state: part.state,
    markup,
    get prepare() {
      runnable ??= markupCanRun(original);
      return runnable ? prepare : undefined;
    },
  };
}

export interface PageWholeAnswerProps {
  answer?: PageAnswer | null;
  pageSketchSvg?: string;
  onRemark: (text: string) => void;
  onDraw: () => void;
}

export function OpenedPage({
  project, projectName, name: opened, page, close,
  tab = false, onArea, onSend, onCopy, onEscape,
  answering, wholeAnswer, onDocument,
}: {
  project: string;
  projectName: string;
  name: string;
  page?: BoardPage;
  close?: () => void;
  /** Render the quiet one-line workspace-tab header (the tab owns title, maker mark, and close). */
  tab?: boolean;
  onArea?: (area: string) => void;
  onSend?: (address: string) => void;
  onCopy?: (address: string) => void | Promise<void>;
  onEscape?: () => void;
  answering?: StillAnswerHandlers;
  wholeAnswer?: PageWholeAnswerProps;
  onDocument?: (doc: Document | null) => void;
}) {
  const receipt = useRunReceipt(page);
  const [liveVersion, run] = useState('');
  const [sections, setSections] = useState<PageSection[]>([]);
  const [activePiece, setActivePiece] = useState<string>();
  const [jumpTo, setJumpTo] = useState<{ piece: string; seq: number }>();
  const [editingPageRemark, setEditingPageRemark] = useState(false);
  const [pageRemarkDraft, setPageRemarkDraft] = useState('');
  const jumpSeq = useRef(0);
  const closeKey = !tab && close && (
    <Key rank="quiet" cap="esc" aria-label="Close page" onClick={close}>Close page</Key>
  );
  const [display, setDisplay] = useState<Awaited<ReturnType<typeof readPage>>>();
  const [error, setError] = useState('');
  useLayoutEffect(() => {
    const transfer = new AbortController();
    let active = true;
    setDisplay(undefined);
    setSections([]);
    setActivePiece(undefined);
    setEditingPageRemark(false);
    setError('');
    // The tile's own read is shared, so closing the page must not cut it off for the tile.
    if (opened && page)
      void sharedPage(project, opened, page, undefined, transfer.signal).then(
        (value) => {
          if (active) setDisplay(value);
        },
        (e) => {
          if (active) setError(e.message ?? String(e));
        },
      );
    return () => {
      active = false;
      transfer.abort();
    };
  }, [project, opened, page?.version, page?.generation]);
  const stillPieces = useMemo(() => (page ? piecesForStill(page, opened) : undefined), [page, opened]);
  const publication = usePublication(project, tab && page && opened === qualifiedAddress(page) ? page : undefined, display?.markup);
  const publishing = Boolean(publication.action || publication.rows);
  if (error) return <div class="page-opened page-opened-state">{closeKey}<p role="alert">{error}</p></div>;
  if (!display || !page || !stillPieces || display.version !== page.version) return <div class="page-opened page-opened-state">{closeKey}</div>;
  const liveKey = opened + (page.generation ?? display.version);
  const running = liveVersion === liveKey;
  const when = new Date(page.time);
  const baseAddress = qualifiedAddress(page);
  const openedPiece = opened.startsWith(baseAddress + '/') ? opened.slice(baseAddress.length + 1) : undefined;
  const shownPiece = openedPiece ?? activePiece;
  const canAnswerWhole = Boolean(tab && !running && !openedPiece && wholeAnswer);
  const pointable = {
    ...stillPieces,
    form: display.form,
    answering: !running && !openedPiece ? answering : undefined,
    headAnswers: canAnswerWhole,
  };

  // Answer tally in the page head, only when the page has answerable parts.
  const tallyModel = !openedPiece && page.answers ? computeTally(page.answers, wholeAnswer?.answer?.marks ?? {}) : undefined;
  const tallyItems = tallyModel
    ? [
        ...tallyModel.entries.filter((e) => e.count > 0),
        ...(tallyModel.open > 0 ? [{ word: 'open', label: 'open', meaning: 'open' as const, count: tallyModel.open }] : []),
      ]
    : [];
  const tallyKey = tallyItems.map((t) => `${t.count} ${t.label}`).join(', ');
  const tally = tallyItems.length ? (
    <span class="kit-head-tally" aria-label={tallyKey}>
      {tallyItems.map((item) => (
        <span key={item.word} class="kit-head-tally-item" data-meaning={item.meaning}>
          <b>{item.count}</b> {item.label}
        </span>
      ))}
    </span>
  ) : undefined;

  const pageRemark = wholeAnswer?.answer?.page_remark ?? undefined;
  const pageSketch = wholeAnswer?.answer?.page_sketch ?? undefined;
  const pageRemarkKey = canAnswerWhole && (
    <Key
      rank="quiet"
      onClick={() => {
        setPageRemarkDraft(pageRemark ?? '');
        setEditingPageRemark(true);
      }}
    >
      {pageRemark ? 'Edit remark' : 'Add remark'}
    </Key>
  );
  const pageDrawKey = canAnswerWhole && (
    <Key
      rank="quiet"
      icon={<I n={pageSketch ? 'clip' : 'draw'} />}
      onClick={() => wholeAnswer!.onDraw()}
    >
      {pageSketch ? 'View sketch' : 'Draw'}
    </Key>
  );
  const runKey = !publication.reader && display.prepare && (
    <Key icon={<I n="play" />} title={receipt.reason} data-run-hint={receipt.reason} data-asks-run={!running && receipt.pending || undefined} onClick={() => run(running ? '' : liveKey)}>
      {running ? 'Return to still' : 'Run page'}
    </Key>
  );
  const sendKey = !publication.reader && onSend && (
    <Key trailing={<I n="chev" />} onClick={() => onSend(opened)}>Send to agent</Key>
  );
  const showWholeStrip = canAnswerWhole && (editingPageRemark || Boolean(pageRemark) || Boolean(pageSketch));
  const content = (
    <>
      {showWholeStrip && (
        <div class="page-whole-answer" aria-label="Whole page answer">
          {editingPageRemark ? (
            <form
              class="page-whole-answer-row"
              onSubmit={(e) => {
                e.preventDefault();
                wholeAnswer!.onRemark(pageRemarkDraft);
                setEditingPageRemark(false);
              }}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === 'Escape' && !e.isComposing) {
                  e.preventDefault();
                  setEditingPageRemark(false);
                }
              }}
            >
              <span class="person-remark-author"><I n="you" />You</span>
              <Field
                autoFocus
                hint="Remark on whole page"
                placeholder="Write a remark about this page"
                value={pageRemarkDraft}
                onInput={setPageRemarkDraft}
              />
              <Key type="submit">Save remark</Key>
            </form>
          ) : (
            <div class="page-whole-answer-row">
              {pageRemark && (
                <button
                  type="button"
                  class="person-remark-read"
                  aria-label="Edit remark on whole page"
                  onClick={() => {
                    setPageRemarkDraft(pageRemark);
                    setEditingPageRemark(true);
                  }}
                >
                  <span class="person-remark-author"><I n="you" />You</span>
                  <RemarkQuote text={pageRemark} />
                </button>
              )}
              {pageSketch && (
                <div class="page-whole-sketch-preview">
                  {wholeAnswer?.pageSketchSvg && (
                    <button
                      type="button"
                      class="page-whole-sketch-thumb"
                      aria-label="View whole page sketch"
                      onClick={() => wholeAnswer!.onDraw()}
                      dangerouslySetInnerHTML={{ __html: wholeAnswer.pageSketchSvg }}
                    />
                  )}
                  <Key rank="quiet" icon={<I n="clip" />} onClick={() => wholeAnswer!.onDraw()}>
                    View sketch
                  </Key>
                </div>
              )}
            </div>
          )}
        </div>
      )}
      {display.run && client.offers('pages.cell') ? (
        <div class="page-run-form">
          <RunForm {...display.run} project={project} projectName={projectName} name={opened} version={display.version}
            runReason={receipt.reason} pending={receipt.pending} onRan={receipt.acknowledge}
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
            prepare={display.prepare} onOpened={receipt.acknowledge}
            jumpTo={jumpTo}
            onDocument={onDocument}
            onSections={tab && !running ? setSections : undefined}
            onActivePiece={tab && !running ? setActivePiece : undefined}
            onEscape={onEscape}
          />
        </div>
      )}
    </>
  );
  const sharedFacts = {
    fileCount: changedFileCount(page),
    changed: page.described_files_changed,
    title: display.title,
    state: toKitState(display.state),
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
          name={opened}
          pageAddress={baseAddress}
          area={page.area}
          piece={running ? openedPiece : shownPiece}
          sections={running ? [] : sections}
          tally={tally}
          tallyKey={tallyKey}
          onArea={onArea}
          onJump={(piece) => setJumpTo({ piece, seq: ++jumpSeq.current })}
          publishing={publishing}
          readOnly={publication.reader}
          actions={(pageRemarkKey || pageDrawKey || runKey || sendKey || publication.action) ? <>
            {pageRemarkKey}{pageDrawKey}{runKey}{sendKey}{publication.action}
          </> : undefined}
        >
          {publication.rows}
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

/** Workspace tab view for a board page: quiet breadcrumb head, full-pane surface, in-place answering, Send dialog, and Escape-to-close. */
export function PageTabView({
  project, projectName, address, page, focused = true, onOpenPage: _onOpenPage, onArea, onClose, onRefreshRun,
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
  const stillDocRef = useRef<Document | null>(null);
  const [compose, sendTo] = useState('');
  const [answer, setAnswer] = useState<PageAnswer | null>(null);
  const [sketchSvgs, setSketchSvgs] = useState<Record<string, string>>({});
  const [pageSketchSvg, setPageSketchSvg] = useState<string>();
  const [drawingTarget, setDrawingTarget] = useState<{ piece: string | null; backdrop: CapturedBackdrop } | null>(null);
  const bridge = useMemo(() => createWorkspacePromptBridge(project), [project]);
  const base = page ? qualifiedAddress(page) : address;
  const isWholePage = Boolean(page && address === base && page.state !== 'idea_bin');
  const canAnswer = isWholePage && !page?.publication?.foreign && answersSupported();

  useEffect(() => () => {
    if (page && onRefreshRun && isRunForm(page.form, page.files[0]?.name ?? '')) onRefreshRun(page);
  }, [page?.version, onRefreshRun]);

  // Subscribe to per-version answer state from core (shared live across windows, cleared on next version).
  useEffect(() => {
    setAnswer(null);
    setSketchSvgs({});
    setPageSketchSvg(undefined);
    setDrawingTarget(null);
    if (!canAnswer || !page) return;
    return watchPageAnswer(project, base, page.version, (next) => setAnswer(next));
  }, [canAnswer, project, base, page?.version]);

  // Load SVG markup for any attached part sketches and whole-page sketch.
  const sketchManifest = useMemo(() => {
    if (!answer) return '';
    const partEntries = Object.entries(answer.sketches)
      .filter((entry): entry is [string, NonNullable<typeof entry[1]>] => Boolean(entry[1]))
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([piece, s]) => `${piece}:${s.digest}`);
    return `${answer.page_sketch?.digest ?? ''}|${partEntries.join(',')}`;
  }, [answer]);

  useEffect(() => {
    if (!answer || !page || !canAnswer) return;
    let active = true;
    const neededParts = Object.entries(answer.sketches).filter(
      (entry): entry is [string, NonNullable<typeof entry[1]>] => Boolean(entry[1]),
    );
    if (!neededParts.length) {
      setSketchSvgs({});
    } else {
      void Promise.all(
        neededParts.map(async ([piece, sketch]) => {
          const svg = await fetchAnswerSketch(project, base, page.version, piece, sketch.digest);
          return [piece, svg] as const;
        }),
      ).then(
        (pairs) => {
          if (active) setSketchSvgs(Object.fromEntries(pairs));
        },
        (e) => fail(String(e)),
      );
    }
    if (!answer.page_sketch) {
      setPageSketchSvg(undefined);
    } else {
      void fetchAnswerSketch(project, base, page.version, null, answer.page_sketch.digest).then(
        (svg) => { if (active) setPageSketchSvg(svg); },
        (e) => fail(String(e)),
      );
    }
    return () => { active = false; };
  }, [project, base, page?.version, canAnswer, sketchManifest]);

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

  const applyEdit = (edit: Parameters<typeof editPageAnswer>[3]) => {
    if (!page) return;
    void editPageAnswer(project, base, page.version, edit).then(setAnswer, (e) => fail(String(e)));
  };

  const openSketchFor = (piece: string | null) => {
    if (!page) return;
    const backdrop = capturePartBackdrop(stillDocRef.current, piece, page.pieces);
    setDrawingTarget({ piece, backdrop });
  };

  const answering: StillAnswerHandlers | undefined = canAnswer && page ? {
    spec: page.answers,
    answer,
    sketchSvgs,
    onMark: (piece, mark) => applyEdit({ kind: 'mark', piece, mark }),
    onRemark: (piece, text) => applyEdit({ kind: 'remark', piece, text }),
    onDraw: (piece) => openSketchFor(piece),
  } : undefined;

  const wholeAnswer: PageWholeAnswerProps | undefined = canAnswer && page ? {
    answer,
    pageSketchSvg,
    onRemark: (text) => applyEdit({ kind: 'remark', piece: null, text }),
    onDraw: () => openSketchFor(null),
  } : undefined;

  const attachments = useMemo(() => {
    if (!page || !answer) return [];
    const list: { label: string; file: string; svg?: string }[] = [];
    for (const p of page.pieces) {
      if (p.state === 'idea_bin') continue;
      const sketch = answer.sketches[p.name];
      if (sketch) {
        list.push({ label: pieceDisplayName(page, p.name), file: sketch.file, svg: sketchSvgs[p.name] });
      }
    }
    if (answer.page_sketch) {
      list.push({ label: 'Whole page', file: answer.page_sketch.file, svg: pageSketchSvg });
    }
    return list;
  }, [page, answer, sketchSvgs, pageSketchSvg]);

  const composedPrompt = answer?.prompt?.trim() ? answer.prompt : '';
  const drawingPiece = drawingTarget?.piece ?? null;
  const drawingMark = drawingPiece && page?.answers && answer?.marks[drawingPiece]
    ? page.answers.marks.find((m) => m.word === answer.marks[drawingPiece])
    : undefined;
  const drawingLabel = drawingPiece && page ? pieceDisplayName(page, drawingPiece) : (page?.title ?? 'Whole page');
  const drawingFile = drawingPiece
    ? (answer?.sketches[drawingPiece]?.file ?? `${drawingPiece}.svg`)
    : (answer?.page_sketch?.file ?? `${page?.name ?? 'page'}.svg`);
  const drawingExistingSvg = drawingPiece ? sketchSvgs[drawingPiece] : pageSketchSvg;

  return (
    <div ref={root} class="page-tab-view" role="tabpanel" aria-label={page?.title ?? address}>
      <OpenedPage
        key={JSON.stringify([address, page?.version ?? ''])}
        tab
        project={project}
        projectName={projectName}
        name={address}
        page={page}
        answering={answering}
        wholeAnswer={wholeAnswer}
        onDocument={(doc) => { stillDocRef.current = doc; }}
        onArea={onArea}
        onSend={sendTo}
        onCopy={(text) => bridge.writeClipboard(text).catch((e) => fail(String(e)))}
        onEscape={focused ? onClose : undefined}
      />
      {drawingTarget && page && (
        <PartSketchDialog
          targetLabel={drawingLabel}
          fileLabel={drawingFile}
          mark={drawingMark}
          backdrop={drawingTarget.backdrop}
          existingSvg={drawingExistingSvg}
          onAttach={async (svgSource) => {
            const next = await uploadAndAttachSketch(project, base, page.version, drawingPiece, drawingFile, svgSource);
            setAnswer(next);
            if (drawingPiece) setSketchSvgs((prev) => ({ ...prev, [drawingPiece]: svgSource }));
            else setPageSketchSvg(svgSource);
          }}
          onRemove={drawingExistingSvg ? async () => {
            const next = await editPageAnswer(project, base, page.version, { kind: 'remove_sketch', piece: drawingPiece });
            setAnswer(next);
          } : undefined}
          close={() => setDrawingTarget(null)}
        />
      )}
      {compose && !page?.publication?.foreign && (
        <PersonGive
          project={project}
          name={compose}
          version={page?.version}
          title={page && compose === base ? page.title : undefined}
          initialSentence={composedPrompt || undefined}
          attachments={composedPrompt ? attachments : undefined}
          formatPrompt={composedPrompt ? ((_name, text) => (text ?? '').trim() || composedPrompt) : undefined}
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
