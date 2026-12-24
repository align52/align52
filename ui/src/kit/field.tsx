// The app's one typing field family ("Fine grain", round 3): native input, textarea or contenteditable on a plain
// ground that passes without a step into crisp 4 px dither cells and 1 px grain at the far end. Measurement runs only
// on input, focus/blur and resize via a single offscreen canvas context (zero layout thrash, never reading secret text
// out of password inputs).
import type { ComponentChildren, CSSProperties, RefObject } from 'preact';
import { useCallback, useLayoutEffect, useRef } from 'preact/hooks';
import { Refused } from '../signs/index.tsx';
import { FIELD_DARK_GRAIN, FIELD_LIGHT_GRAIN, fieldCellsImage } from './dither.ts';

export type FieldSize = 'default' | 'compact' | 'command' | 'tall' | 'find';

export interface FieldProps {
  /** A noun: what the field holds ("Note", "Name", "Code"). Used as aria-label and default placeholder. */
  hint: string;
  /** Visible placeholder when different from `hint` (pass "" for none). */
  placeholder?: string;
  /** Accessible name when different from `hint`. */
  label?: string;
  value?: string;
  defaultValue?: string;
  onInput?: (value: string, event: Event) => void;
  onChange?: (value: string, event: Event) => void;
  onKeyDown?: (event: KeyboardEvent) => void;
  onFocus?: (event: FocusEvent) => void;
  onBlur?: (event: FocusEvent) => void;
  onScroll?: (event: Event) => void;
  /** Several lines: half-strength vertical grain on the far side. */
  lines?: boolean;
  /** Smooth prompts have their own painted ground and need no text or grain measurements. */
  paper?: 'prompt' | 'leaf' | 'smooth';
  /** Text role face: UI text (default), monospace code (`--f-code`), or numeric monospace (`--f-num`). */
  face?: 'text' | 'code' | 'num';
  /** Height and inset preset matching existing row geometry so boxes and baselines stay fixed. */
  size?: FieldSize;
  /** Wider compact field (Settings › Voice / Speech sheet). */
  wide?: boolean;
  type?: 'text' | 'password';
  disabled?: boolean;
  readOnly?: boolean;
  /** Refused state: `true` tints the far-end texture; a non-empty string also shows the refusal mark and reason below. */
  refused?: boolean | string;
  /** Holds focus or hover appearance still for gallery and visual check fixtures. */
  show?: 'focus' | 'hover';
  id?: string;
  maxLength?: number;
  autoComplete?: string;
  autoFocus?: boolean;
  inputRef?: RefObject<HTMLInputElement | HTMLTextAreaElement | null>;
  class?: string;
  inputClass?: string;
  inputStyle?: CSSProperties;
  inputProps?: Record<`data-${string}` | `aria-${string}`, string | boolean | undefined>;
}

export interface FieldSurfaceProps {
  /** Text value (or revision key) triggering re-measurement when content changes. */
  value: string;
  /** Noun shown when empty, measured so the texture clears it. */
  hint?: string;
  lines?: boolean;
  paper?: 'prompt' | 'leaf';
  disabled?: boolean;
  readOnly?: boolean;
  refused?: boolean | string;
  show?: 'focus' | 'hover';
  class?: string;
  /** Custom measurer for rich contenteditable lines (bold title, checkbox indents). */
  measure?: (content: HTMLElement, font: string, innerWidth: number) => { empty: boolean; width: number };
  onClick?: (e: MouseEvent) => void;
  onDblClick?: (e: MouseEvent) => void;
  /** Exposes the re-measurement callback for imperative contenteditable edits (Enter, checkbox toggles, undo). */
  syncRef?: RefObject<(() => void) | null>;
  children: ComponentChildren;
  dataAttrs?: Record<string, string | boolean | undefined>;
}

let grainInstalled = false;
function ensureFieldGrain() {
  if (grainInstalled || typeof document === 'undefined') return;
  grainInstalled = true;
  const root = document.documentElement.style;
  root.setProperty('--kit-field-light-grain', FIELD_LIGHT_GRAIN);
  root.setProperty('--kit-field-dark-grain', FIELD_DARK_GRAIN);
}

let measureCtx: CanvasRenderingContext2D | null | undefined;
function getMeasureContext(): CanvasRenderingContext2D | null {
  if (measureCtx === undefined) {
    try {
      measureCtx = typeof document !== 'undefined' ? document.createElement('canvas').getContext('2d') : null;
    } catch {
      measureCtx = null;
    }
  }
  return measureCtx;
}

export function measureLineWidth(text: string, font: string): number {
  if (!text) return 0;
  const ctx = getMeasureContext();
  if (!ctx) return text.length * 7.5;
  ctx.font = font;
  return ctx.measureText(text).width;
}

/** Measures the widest visual line of wrapped multiline text cheaply in canvas, short-circuiting once full width. */
export function measureMultilineWidth(text: string, font: string, maxWidth: number): number {
  if (!text || maxWidth <= 0) return 0;
  if (text.length > 2000) return maxWidth;
  const ctx = getMeasureContext();
  if (!ctx) return Math.min(maxWidth, text.length * 7.5);
  ctx.font = font;
  const spaceW = ctx.measureText(' ').width;
  let widest = 0;
  for (const para of text.split('\n')) {
    if (!para) continue;
    const raw = ctx.measureText(para).width;
    if (raw <= maxWidth) {
      if (raw > widest) widest = raw;
      continue;
    }
    // Wrap on spaces to find the widest wrapped segment of this paragraph.
    let lineW = 0;
    for (const word of para.split(' ')) {
      const wordW = ctx.measureText(word).width;
      if (lineW === 0) {
        lineW = wordW;
      } else if (lineW + spaceW + wordW <= maxWidth) {
        lineW += spaceW + wordW;
      } else {
        if (lineW > widest) widest = lineW;
        lineW = wordW;
      }
      if (lineW >= maxWidth) {
        widest = maxWidth;
        break;
      }
    }
    if (lineW > widest) widest = Math.min(maxWidth, lineW);
    if (widest >= maxWidth - 8) return maxWidth;
  }
  return Math.min(maxWidth, widest);
}

interface SyncCache {
  node: HTMLElement | null;
  left: string;
  right: string;
  cellY: string;
  grainY: string;
  cells: string;
  empty: boolean;
  full: boolean;
  focused: boolean;
}

function writeIfChanged(box: HTMLElement, cache: SyncCache, next: Omit<SyncCache, 'node'>) {
  if (cache.node !== box) {
    cache.node = box;
    cache.left = '';
    cache.right = '';
    cache.cellY = '';
    cache.grainY = '';
    cache.cells = '';
    cache.empty = !next.empty;
    cache.full = !next.full;
    cache.focused = !next.focused;
  }
  if (cache.left !== next.left) {
    box.style.setProperty('--field-free-left', next.left);
    cache.left = next.left;
  }
  if (cache.right !== next.right) {
    box.style.setProperty('--field-free-right', next.right);
    cache.right = next.right;
  }
  if (cache.cellY !== next.cellY) {
    box.style.setProperty('--field-cell-y', next.cellY);
    cache.cellY = next.cellY;
  }
  if (cache.grainY !== next.grainY) {
    box.style.setProperty('--field-grain-y', next.grainY);
    cache.grainY = next.grainY;
  }
  if (cache.cells !== next.cells) {
    box.style.setProperty('--field-cells', next.cells);
    cache.cells = next.cells;
  }
  if (cache.empty !== next.empty) {
    box.toggleAttribute('data-empty', next.empty);
    cache.empty = next.empty;
  }
  if (cache.full !== next.full) {
    box.toggleAttribute('data-full', next.full);
    cache.full = next.full;
  }
  if (cache.focused !== next.focused) {
    box.toggleAttribute('data-focused', next.focused);
    cache.focused = next.focused;
  }
}

function useFieldGround(
  boxRef: RefObject<HTMLElement | null>,
  controlRef: RefObject<HTMLElement | null>,
  opts: {
    lines: boolean;
    paper?: FieldProps['paper'];
    hint?: string;
    disabled?: boolean;
    readOnly?: boolean;
    show?: 'focus' | 'hover';
    measure?: (content: HTMLElement, font: string, innerWidth: number) => { empty: boolean; width: number };
  },
  deps: readonly unknown[],
) {
  const cache = useRef<SyncCache>({
    node: null,
    left: '',
    right: '',
    cellY: '',
    grainY: '',
    cells: '',
    empty: false,
    full: false,
    focused: false,
  });
  const optsRef = useRef(opts);
  optsRef.current = opts;

  const sync = useCallback(() => {
    const box = boxRef.current;
    if (!box) return;
    const o = optsRef.current;
    if (o.paper === 'smooth') return;
    const target = controlRef.current;
    const w = box.offsetWidth;
    const h = box.offsetHeight;
    if (w < 1 || h < 1) return;

    const rect = box.getBoundingClientRect();
    const unscaled = Math.abs(rect.width - w) < 0.5 && Math.abs(rect.height - h) < 0.5;
    const cs = getComputedStyle(target ?? box);
    const padL = parseFloat(cs.paddingLeft) || 0;
    const padR = parseFloat(cs.paddingRight) || 0;
    const stylePrefix = cs.fontStyle && cs.fontStyle !== 'normal' ? `${cs.fontStyle} ` : '';
    const font = `${stylePrefix}${cs.fontWeight || '400'} ${cs.fontSize || '13px'} ${cs.fontFamily || 'system-ui, sans-serif'}`;
    const innerW = Math.max(0, w - padL - padR);

    let isEmpty = true;
    let textWidth = 0;

    if (o.measure && target) {
      const m = o.measure(target, font, innerW);
      isEmpty = m.empty;
      textWidth = m.width;
    } else if (target instanceof HTMLInputElement) {
      const len = target.value.length;
      isEmpty = len === 0;
      // Password values are never copied into strings or DOM; only the character count is measured as bullets.
      const text = isEmpty
        ? target.placeholder
        : target.type === 'password'
          ? '•'.repeat(Math.min(len, 256))
          : target.value;
      textWidth = measureLineWidth(text, font);
    } else if (target instanceof HTMLTextAreaElement) {
      isEmpty = target.value.length === 0;
      textWidth = isEmpty
        ? measureLineWidth(target.placeholder, font)
        : measureMultilineWidth(target.value, font, innerW);
    } else if (target) {
      const content = target.textContent ?? '';
      isEmpty = target.hasAttribute('data-empty') || content.length === 0;
      textWidth = isEmpty
        ? measureLineWidth(o.hint ?? '', font)
        : o.lines
          ? measureMultilineWidth(content, font, innerW)
          : measureLineWidth(content, font);
    }

    const active = document.activeElement;
    const focused = !o.disabled && !o.readOnly && (o.show === 'focus' || (target !== null && (active === target || box.contains(active))));
    const compact = w < 128;
    const gap = compact ? (focused ? 10 : 1) : (focused ? 12 : 4);
    const rightMargin = o.lines ? (o.paper === 'leaf' ? 5 : 4) : 0;
    const minRun = Math.min(w >= 64 ? 20 : 16, Math.max(16, Math.floor(w - rightMargin)));

    let leftOffset: number;
    let rightOffset: number;
    let cellY: number;
    let grainY: number;
    let freeW: number;
    let rawFree: number;

    if (unscaled) {
      // Snap decoration edges and cell/grain origins to exact whole CSS pixels (whole device pixels at 1× and 2×).
      const snappedRight = Math.floor(rect.right - rightMargin);
      rightOffset = Math.max(0, +(rect.right - snappedRight).toFixed(4));
      const contentRight = Math.ceil(rect.left + padL + textWidth + (textWidth > 0 ? gap : 0));
      rawFree = snappedRight - contentRight;
      const maxFree = Math.max(minRun, Math.floor(snappedRight - Math.ceil(rect.left)));
      freeW = Math.max(minRun, Math.min(maxFree, rawFree));
      const snappedLeft = snappedRight - freeW;
      leftOffset = +(snappedLeft - rect.left).toFixed(4);
      cellY = +(Math.round(rect.top + (rect.height - 24) / 2) - rect.top).toFixed(4);
      grainY = +(Math.round(rect.top) - rect.top).toFixed(4);
    } else {
      rightOffset = rightMargin;
      const contentRight = Math.ceil(padL + textWidth + (textWidth > 0 ? gap : 0));
      rawFree = Math.floor(w - rightMargin) - contentRight;
      const maxFree = Math.max(minRun, Math.floor(w - rightMargin));
      freeW = Math.max(minRun, Math.min(maxFree, rawFree));
      leftOffset = Math.floor(w - rightMargin) - freeW;
      cellY = Math.round((h - 24) / 2);
      grainY = 0;
    }

    const full = !isEmpty && rawFree <= 28;
    const cells = fieldCellsImage(freeW, o.lines);

    writeIfChanged(box, cache.current, {
      left: `${leftOffset}px`,
      right: `${rightOffset}px`,
      cellY: `${cellY}px`,
      grainY: `${grainY}px`,
      cells,
      empty: isEmpty,
      full,
      focused,
    });
  }, []);

  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    if (optsRef.current.paper === 'smooth') return;
    ensureFieldGrain();
    let alive = true;
    // Parent layout effects (e.g. sheet open animations or scroll positioning) run after child effects:
    // inspect once on the next frame and wait for any finite ancestor animations to finish before snapping.
    const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(() => {
      if (!alive) return;
      const pending: Promise<unknown>[] = [];
      for (let p: Element | null = box; p; p = p.parentElement) {
        if (typeof p.getAnimations === 'function') {
          for (const a of p.getAnimations()) {
            if (a.playState === 'running' && a.effect?.getTiming().iterations !== Infinity) {
              pending.push(a.finished.catch(() => {}));
            }
          }
        }
      }
      if (pending.length) {
        void Promise.all(pending).then(() => {
          if (alive) sync();
        });
      } else {
        sync();
      }
    }) : 0;
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(sync) : null;
    ro?.observe(box);
    void document.fonts?.ready?.then(() => { if (alive) sync(); });
    return () => {
      alive = false;
      if (raf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf);
      ro?.disconnect();
    };
  }, [opts.paper === 'smooth']);

  // A controlled input normally commits in the same turn. Let its layout
  // effect do the measurement once, retaining a fallback for uncontrolled
  // edits and handlers that defer their state update.
  const pending = useRef(false);
  useLayoutEffect(() => {
    pending.current = false;
    sync();
  }, deps);

  const edited = () => {
    if (opts.paper === 'smooth' || pending.current) return;
    pending.current = true;
    queueMicrotask(() => {
      if (!pending.current) return;
      pending.current = false;
      sync();
    });
  };
  return {sync, edited};
}

/** Shares the exact field family ground with a native contenteditable element (e.g. board note writer). */
export function FieldSurface({
  value,
  hint,
  lines = true,
  paper = 'leaf',
  disabled,
  readOnly,
  refused,
  show,
  class: cls,
  measure,
  onClick,
  onDblClick,
  syncRef,
  children,
  dataAttrs,
}: FieldSurfaceProps) {
  const boxRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLElement | null>(null);
  const isRefused = Boolean(refused);
  const hasStack = typeof refused === 'string';
  const refusedText = hasStack && refused ? refused : undefined;

  useLayoutEffect(() => {
    contentRef.current = boxRef.current?.querySelector<HTMLElement>('[contenteditable],[role=textbox],textarea,input') ?? null;
  });

  const {sync} = useFieldGround(
    boxRef,
    contentRef,
    { lines, paper, hint, disabled, readOnly, show, measure },
    [value, hint, lines, paper, disabled, readOnly, isRefused, show],
  );
  if (syncRef) (syncRef as { current: (() => void) | null }).current = sync;

  const surface = (
    <div
      ref={boxRef}
      {...dataAttrs}
      class={['kit-field-box', cls].filter(Boolean).join(' ')}
      data-lines={lines || undefined}
      data-paper={lines ? paper : undefined}
      data-disabled={disabled || undefined}
      data-readonly={readOnly || undefined}
      data-refused={isRefused ? 'true' : undefined}
      data-show={show}
      onClick={onClick}
      onDblClick={onDblClick}
      onInputCapture={sync}
      onFocusCapture={sync}
      onBlurCapture={sync}
      onCompositionUpdateCapture={sync}
      onCompositionEndCapture={sync}
    >
      <span class="kit-field-remaining" aria-hidden="true"><i class="kit-field-cells" /></span>
      {children}
    </div>
  );

  if (!hasStack) return surface;
  return (
    <div class="kit-field-stack">
      {surface}
      {refusedText && <Refused class="kit-field-failure">{refusedText}</Refused>}
    </div>
  );
}
export function Field({
  hint,
  placeholder,
  label,
  value,
  defaultValue,
  onInput,
  onChange,
  onKeyDown,
  onFocus,
  onBlur,
  onScroll,
  lines = false,
  paper,
  face,
  size,
  wide = false,
  type = 'text',
  disabled,
  readOnly,
  refused,
  show,
  id,
  maxLength,
  autoComplete = 'off',
  autoFocus,
  inputRef,
  class: cls,
  inputClass,
  inputStyle,
  inputProps,
}: FieldProps) {
  const boxRef = useRef<HTMLSpanElement>(null);
  const localRef = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);
  const setRef = (node: HTMLInputElement | HTMLTextAreaElement | null) => {
    localRef.current = node;
    if (inputRef) (inputRef as { current: HTMLInputElement | HTMLTextAreaElement | null }).current = node;
  };
  const visiblePlaceholder = placeholder !== undefined ? placeholder : hint;
  const ariaLabel = label !== undefined ? label : hint;
  const isRefused = Boolean(refused);
  const hasStack = typeof refused === 'string';
  const refusedText = hasStack && refused ? refused : undefined;

  const {sync, edited} = useFieldGround(
    boxRef,
    localRef,
    { lines, paper, hint: visiblePlaceholder, disabled, readOnly, show },
    [value, defaultValue, visiblePlaceholder, lines, paper, disabled, readOnly, isRefused, show, face, size],
  );

  useLayoutEffect(() => {
    if (autoFocus && !disabled) {
      localRef.current?.focus({ preventScroll: true });
      sync();
    }
  }, []);

  const handleInput = (e: Event) => {
    onInput?.((e.currentTarget as HTMLInputElement | HTMLTextAreaElement).value, e);
    edited();
  };
  const handleChange = (e: Event) => {
    sync();
    onChange?.((e.currentTarget as HTMLInputElement | HTMLTextAreaElement).value, e);
  };
  const handleFocus = (e: FocusEvent) => {
    sync();
    onFocus?.(e);
  };
  const handleBlur = (e: FocusEvent) => {
    sync();
    onBlur?.(e);
  };

  const controlClass = inputClass ? `kit-field ${inputClass}` : 'kit-field';
  const wrapClass = ['kit-field-box', cls].filter(Boolean).join(' ');

  const valueProps = value !== undefined ? { value } : defaultValue !== undefined ? { defaultValue } : {};
  const changeProps = onChange ? { onChange: handleChange } : {};

  const control = lines
    ? <textarea
        {...inputProps}
        {...valueProps}
        {...changeProps}
        ref={setRef as (n: HTMLTextAreaElement | null) => void}
        id={id}
        class={controlClass}
        style={inputStyle}
        data-lines
        rows={3}
        placeholder={visiblePlaceholder}
        aria-label={ariaLabel}
        disabled={disabled}
        readOnly={readOnly}
        maxLength={maxLength}
        autoFocus={autoFocus}
        data-show={show}
        data-refused={isRefused ? 'true' : undefined}
        onInput={handleInput}
        onCompositionUpdate={sync}
        onCompositionEnd={sync}
        onFocus={handleFocus}
        onBlur={handleBlur}
        onKeyDown={onKeyDown}
        onScroll={onScroll}
        spellcheck={false}
      />
    : <input
        {...inputProps}
        {...valueProps}
        {...changeProps}
        ref={setRef as (n: HTMLInputElement | null) => void}
        id={id}
        class={controlClass}
        style={inputStyle}
        type={type as 'text'}
        placeholder={visiblePlaceholder}
        aria-label={ariaLabel}
        disabled={disabled}
        readOnly={readOnly}
        maxLength={maxLength}
        autoComplete={autoComplete}
        autoFocus={autoFocus}
        data-show={show}
        data-refused={isRefused ? 'true' : undefined}
        onInput={handleInput}
        onCompositionUpdate={sync}
        onCompositionEnd={sync}
        onFocus={handleFocus}
        onBlur={handleBlur}
        onKeyDown={onKeyDown}
        onScroll={onScroll}
        spellcheck={false}
      />;

  const box = (
    <span
      ref={boxRef}
      class={wrapClass}
      data-lines={lines || undefined}
      data-paper={lines ? (paper ?? 'prompt') : undefined}
      data-face={face}
      data-size={size}
      data-wide={wide || undefined}
      data-disabled={disabled || undefined}
      data-readonly={readOnly || undefined}
      data-refused={isRefused ? 'true' : undefined}
      data-show={show}
    >
      {paper !== 'smooth' && <span class="kit-field-remaining" aria-hidden="true"><i class="kit-field-cells" /></span>}
      {control}
    </span>
  );

  if (!hasStack) return box;
  return (
    <span class="kit-field-stack">
      {box}
      {refusedText && <Refused class="kit-field-failure">{refusedText}</Refused>}
    </span>
  );
}

/** Alias on the same field family, preserved for callers and kit gallery/check fixtures. */
export function DitherField(props: Omit<FieldProps, 'lines'> & { value: string }) {
  return <Field {...props} class={props.class ? `kit-dither-field ${props.class}` : 'kit-dither-field'} />;
}
