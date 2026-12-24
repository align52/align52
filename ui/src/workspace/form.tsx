import { Key as ActionKey, keyFace, useKeyInk, InKey } from '../kit/key.tsx';
import { RowSurface } from '../kit/rows.tsx';
import { Failed, Refused } from '../signs/index.tsx';
// The parts of a form, wherever one is: Settings, and the sheets that ask before something leaves this Mac. One row
// for every setting: its question at the left, the answer at the right (a value to read, a control to change it). What
// the choice means (what is sent, what is stored, what costs power) is its hint, which Settings says in the foot of its
// window while the row has the pointer or the keyboard, and the sheets that ask before something leaves this Mac under
// the answer.
// Every row shares the two columns of its section (window.css .set-pane), so labels stand on one edge and answers on
// another.
import { type ComponentChildren, createContext, Fragment } from 'preact';
import { useContext, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { PrefPatch, Shortcut } from '../../../core/proto/protocol.ts';
import { heldNow, isModifier, keyName, pressed, recorder } from '../keys.ts';
import { nextFrame } from '../frame.ts';
import { usePicker, type PickerPlacement } from '../picker.ts';
import { I, Key, keyIcon } from '../ui.tsx';
import './form.css';
import { call, fail, redraw, sentence, ui } from './model.ts';

/** What the foot of the Settings window says: the hint of the row the pointer is on, else of the row that has the
 *  keyboard, else nothing (`footing`; Frame `hint`). Nothing else says what a row's choice means. Each is kept with the
 *  row it is of, so that a hint that changes with the row's state (a sentence) is said as it changes. */
type Said = { by: object; hint: ComponentChildren; refused?: boolean } | null;
/** `all`: the hint of every row of the section shown, for which the foot keeps room (`room`, Frame): it is as tall as
 *  the longest of them at the window's width, so a hint is read in full and the foot does not change height as the
 *  pointer goes from row to row (docs/ui-rules.md, rule 1: the full text one interaction away). */
export const foot: { focus: Said; point: Said; all: Map<object, ComponentChildren> } = { focus: null, point: null, all: new Map() };
const wordsOf = (h: ComponentChildren): string => (h == null || typeof h === 'boolean' ? '' : Array.isArray(h) ? h.map(wordsOf).join('') : typeof h === 'object' ? wordsOf((h as { props?: { children?: ComponentChildren } }).props?.children) : String(h));
// A refusal just made at the keyboard is said even while the pointer rests on another row.
export const footing = () => (foot.focus?.refused ? foot.focus : foot.point ?? foot.focus)?.hint ?? null;
export const room = () => [...foot.all.values()];
export const unfoot = () => ((foot.focus = foot.point = null), undefined);
/** What a control in a row refuses (a recorder's key taken), said where the row's hint is said, in its place, until the
 *  next try: in Settings the foot, so nothing under the row moves (docs/ui-rules.md, Refused: the reason stays). */
const RowSays = createContext<((said: ComponentChildren) => void) | null>(null);
/** In Settings a row's hint is not drawn in the row: the foot says it while the row has the pointer or the keyboard.
 *  Elsewhere (the sheets that ask before something leaves this Mac) it stands under the answer. A row without a name
 *  (the keys of a form) keeps the label's column empty, and has no line for it where the label stands above. */
export function Row({ name, hint: usual, children, class: extra }: { class?:string; name: ComponentChildren; hint?: ComponentChildren; children: ComponentChildren }) {
  const settings = ui.sheet?.kind === 'settings', me = useRef({}).current;
  const label = useRef<HTMLSpanElement>(null);
  const [refusal, refuse] = useState<ComponentChildren>(null);
  const hint = refusal ?? usual;
  const fullHint = () => {
    const el = label.current;
    return el && el.scrollWidth > el.clientWidth && wordsOf(name)
      ? <>{wordsOf(name)}{hint && <> — {hint}</>}</> : hint;
  };
  const say = (at: 'focus' | 'point') => {
    const text = fullHint();
    if (text && foot[at]?.by !== me) { foot[at] = { by: me, hint:text, refused: !!refusal }; redraw(); }
  };
  const lose = (at: 'focus' | 'point') => foot[at]?.by === me && ((foot[at] = null), redraw());
  // A hint that changes with its row (a sentence or a few words of markup) is said as it changes, the pointer or the
  // keyboard being on the row all the while; compared by its words, since markup is new at every draw.
  useLayoutEffect(() => {
    let changed = false;
    for (const at of ['focus', 'point'] as const) {
      const now = foot[at];
      if (now?.by === me) {
        const text = fullHint();
        if (wordsOf(now.hint) !== wordsOf(text)) { foot[at] = text ? {by:me,hint:text,refused:!!refusal} : null; changed = true; }
      }
    }
    if (settings) {
      const text = fullHint();
      if (wordsOf(foot.all.get(me)) !== wordsOf(text)) { if (text) foot.all.set(me, text); else foot.all.delete(me); changed = true; }
    }
    if (changed) redraw();
  });
  useLayoutEffect(() => () => {
    for (const at of ['focus', 'point'] as const) if (foot[at]?.by === me) foot[at] = null;
    foot.all.delete(me);
  }, [me]);
  return (
    <RowSurface class={extra ? 'set '+extra : 'set'} onFocusIn={settings ? () => say('focus') : undefined} onFocusOut={settings ? (e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && lose('focus') : undefined}
      onPointerEnter={settings ? () => say('point') : undefined} onPointerLeave={settings ? () => lose('point') : undefined}>
      <span ref={label} class="t" title={wordsOf(name)}>{name}</span>
      <div class="c"><RowSays.Provider value={refuse}>{children}</RowSays.Provider>{hint && !settings && <p class="hint">{hint}</p>}</div>
    </RowSurface>
  );
}
/** A press of a control takes the keyboard to it, as Chromium does by itself and WebKit, the Mac's engine, does not: so
 *  that the keys after a click (Tab to the next choice, Space again) start where the person pressed. */
export const taking = (e: MouseEvent) => (e.currentTarget as HTMLElement).focus();
/** The choices of a few of the section shown that do not fit side by side on one line in their place. */
const cramped = new Set<object>();
/** One of a few: the choices side by side, the chosen one marked. In Settings one kind of choice has one form, by the
 *  number of its choices: two or three side by side, four or more a chip that opens the menu of them, each with its
 *  mark (a palette its colours). A row keeps one line (docs/ui-rules.md, rule 1): where the choices of a few of one
 *  row do not fit side by side, those of every row of the section are chips, so a section shows one form of them.
 *  Whether they fit is measured as the window and the text size change, not guessed from their words; the place they
 *  are measured in has no width of its own, so the label's column does not give way to them. */
export function Choice<T extends string | number | boolean>({ name, value, all, set, inline = false }: { inline?: boolean; name: string; value: T; all: [T, ComponentChildren][]; set: (v: T) => void }) {
  const selected = all.findIndex(([id]) => id === value);
  const names = all.map(([, label]) => wordsOf(label));
  const settings = ui.sheet?.kind === 'settings', many = !inline && all.length > 3;
  const place = useRef<HTMLDivElement>(null), side = useRef<HTMLDivElement>(null), me = useRef({}).current;
  // What this one was drawn with: once the section's measure says otherwise, the page is drawn again.
  const drawn = useRef(false);
  drawn.current = cramped.size > 0;
  // Measured against the row's whole answer cell: side by side the choices take a line of it, as wide as they are (the
  // other answers of the row go beside them or under them), whatever else stands in the row.
  useLayoutEffect(() => {
    const box = place.current, row = side.current, cell = box?.parentElement;
    if (!box || !row || !cell || many) return;
    const fit = () => {
      const width = row.getBoundingClientRect().width;
      box.style.setProperty('--side', `${Math.ceil(width)}px`);
      if (width > cell.clientWidth + 0.5) cramped.add(me); else cramped.delete(me);
      if (drawn.current !== cramped.size > 0) redraw();
    };
    // The width the choices are given and the chip that replaces them change what the observed cell holds: both are
    // written in the next frame.
    const fitted = nextFrame(fit), watch = new ResizeObserver(fitted);
    watch.observe(cell);
    watch.observe(row);
    fit();
    return () => { watch.disconnect(); fitted.cancel(); cramped.delete(me); };
  }, [settings, many]);
  const compact = settings && all.length > 1 && (many || cramped.size > 0);
  const arrows = (e: KeyboardEvent) => {
    const radio = (e.target as HTMLElement).closest<HTMLButtonElement>('[role=radio]');
    if (!radio || e.altKey || e.ctrlKey || e.metaKey) return;
    const buttons = Array.from(radio.parentElement!.querySelectorAll('button'));
    const index = buttons.indexOf(radio);
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? buttons.length - 1
      : ['ArrowRight','ArrowDown'].includes(e.key) ? (index + 1) % buttons.length
      : ['ArrowLeft','ArrowUp'].includes(e.key) ? (index + buttons.length - 1) % buttons.length : -1;
    if (next < 0) return;
    e.preventDefault();
    buttons[next]?.click();
  };
  const sideBySide = (
    <div ref={side} class="seg" role="radiogroup" aria-label={name} aria-hidden={compact || undefined} onKeyDown={arrows}>
      {/* While the chip stands for them the choices are only measured: out of reach of Tab and the pointer. */}
      {all.map(([id, label], i) => <ActionKey rank={value === id ? "ordinary" : "quiet"} key={String(id)} type="button" role="radio" aria-checked={value === id} disabled={compact}
        tabIndex={i === Math.max(0, selected) ? 0 : -1} onClick={(e) => (taking(e), set(id))}>{label}</ActionKey>)}
    </div>
  );
  if (!settings) return sideBySide;
  return (
    <div ref={place} class={compact ? 'choice compact' : 'choice'}>
      <span class="choice-side">{sideBySide}</span>
      {compact && <MenuChip name={name} value={String(value)}
        options={all.map(([id, label], i) => ({value:String(id), label:names[i]!, content: typeof label === 'object' && label ? label : undefined}))}
        choose={id => { const choice = all.find(([v]) => String(v) === id); if (choice) set(choice[0]); }} />}
    </div>
  );
}
/** `disabled`: the switch does nothing now (what it is part of is off), and says so by being quiet, as a key does. */
export const Switch = ({ on, name, set, disabled }: { on: boolean; name: string; set: (on: boolean) => void; disabled?: boolean }) => (
  <button type="button" role="switch" class="switch" aria-checked={on} aria-label={name} disabled={disabled} onClick={(e) => (taking(e), set(!on))}><span /></button>
);
/** What could not be read or saved (a setting, a group of rows, a section): a row of its own at the place of what it
 *  stands for, across both columns from the labels' edge and as tall as a row: the red mark, what failed in a sentence
 *  that names it, and the key for the next step (handbook 2.5). Every section says a failure so. */
export const FailedRow = ({ children, keys }: { children: ComponentChildren; keys?: ComponentChildren }) => (
  <RowSurface class="set fail"><div class="c"><Failed as="span" class="v">{children}</Failed>{keys}</div></RowSurface>
);

/** A key combination, recorded: the one in use is shown as a key; a click (or Return, or Space) listens, and the next
 *  combination pressed is tried with `set`. Starting to listen takes the keyboard to the recorder itself: WebKit, the
 *  Mac's engine, gives none to a button it clicked, and the keys would go past it to the sheet (Escape would close it).
 *  Whoever keeps the key decides whether it may be one: a refusal is said in their own words where the row's hint is
 *  (in Settings the foot, so nothing under the row moves), the recorder shakes once, and the key that was in use stays. Escape stops listening and changes nothing, and goes no further; so does leaving the
 *  control, or the sheet closing. `own`: the person chose this key, so there is a way back to the default, named by its
 *  key (`usual`). `value` null: no key is in use. */
export function Recorder({ name, value, own, usual, set }: { name: string; value: Shortcut | null; own: boolean; usual?: Shortcut; set: (key: Shortcut | null) => Promise<unknown> }) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [held, hold] = useState<string | null>(null);
  const [said, say] = useState('');
  const listens = held !== null;
  const refuse = useContext(RowSays);
  useLayoutEffect(() => refuse?.(said ? <span data-sign="refused" role="alert">{said}</span> : null), [said]);
  useLayoutEffect(() => () => refuse?.(null), []);
  // Which recorder listens is kept by the recorder itself: another one going (the section it was in left) leaves it
  // listening, and its own going ends it there and then. (Preact runs an effect's end after the next frame, and a
  // window not drawn has none: a recorder of the section left ended the listening of one pressed in the meantime.)
  const [me] = useState(() => ({}));
  const listen = (on: boolean) => {
    hold(on ? '' : null);
    if (on) recorder.by = me;
    else if (recorder.by === me) recorder.by = null;
  };
  useLayoutEffect(() => () => void (recorder.by === me && (recorder.by = null)), []);
  const tries = (key: Shortcut | null) => {
    listen(false);
    say('');
    set(key).catch((e: unknown) => say(sentence(e instanceof Error ? e.message : String(e))));
  };
  const keys = (e: KeyboardEvent) => {
    // (Its own as well as the state: a key let go in the moment after one was tried belongs to nobody.)
    if (!listens || recorder.by !== me) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.type === 'keyup' || isModifier(e)) return hold(heldNow(e));
    if (e.repeat) return;
    if (e.key === 'Escape' && !heldNow(e)) return listen(false);
    tries(pressed(e));
  };
  return (
    <>
      <ActionKey type="button" ref={trigger} class="rec" data-refused={!!said} aria-pressed={listens} aria-label={`${name}: ${value ? keyName(value) : 'no key'}. ${listens ? 'Press the keys, or Escape to leave it' : 'Press to change it'}`}
        onClick={(e) => (listens ? listen(false) : (taking(e), listen(true)))} onKeyDown={keys} onKeyUp={keys} onBlur={() => listens && listen(false)}>
        {listens ? <>{held && <Key k={held} cap />}<span>{held ? 'and a key' : 'Press the keys'}</span><Key k="esc" /></>
          : value ? <><Key k={keyName(value)} cap /><span>Change</span></> : <span>Record a key</span>}
      </ActionKey>
      {own && !listens && <ActionKey type="button" class="btn" onClick={() => { trigger.current?.focus(); tries(null); }}>{usual ? `Use ${keyName(usual)}` : 'Use the default'}</ActionKey>}
      {said && !refuse && <Refused class="hint">{said}</Refused>}
    </>
  );
}

// Every choice the core keeps is a preference, written at once, so every window follows. One write in flight per
// preference; the latest value waits for it (a hue slider moves faster than the core needs).
const pending = new Map<string, PrefPatch>();
/** The latest edit, including the write in flight, for controls editing one part of a shared preference. */
export function pendingPref(key: string) { return pending.get(key); }

export function setPref(p: PrefPatch, send: typeof call = call) {
  const writing = pending.has(p.id);
  pending.set(p.id, p);
  if (writing) return;
  void send('put', { c: 'prefs', ...p }).catch(fail).finally(() => {
    const next = pending.get(p.id);
    pending.delete(p.id);
    if (next && next !== p) setPref(next, send);
    else redraw();
  });
}

// A compact choice, its menu in the top layer so a short pane or a scrolling
// row cannot clip it.
type ChipChoices = {
  label?:string; face?:ComponentChildren; checked?:string[]; disabled?:(value:string)=>boolean;
  name: string; value: string; menuClass?:string; placement?: PickerPlacement;
  /** `expanded` makes a row that opens or closes more rows in place, and the menu stays open. */
  /** `hint`: what the pointer is told over a row, where that is not the row's own label (null for nothing). */
  options: { value: string; label: string; hint?:string|null; ariaLabel?:string; group?:string; heading?:ComponentChildren; content?: ComponentChildren; menuRole?: "menuitem"; expanded?: boolean; collapsed?: boolean }[];
  choose: (value: string) => void; mark?: ComponentChildren;
  /** What the pointer is told over the key itself, where that is more than its choice. */
  hint?: string;
  /** Where the caret rests once a menu the pointer opened is done with. Opened by a key, it returns to its own key. */
  rest?: () => HTMLElement | null | undefined;
  /** Shown as it is chosen, and no longer chosen here: the New session menu while its agent signs in. */
  locked?: boolean;
};

// Keep the pressed choice focused between mouse-down and click in WebKit.
function mouseFocus(event: MouseEvent) {
  if (event.button !== 0) return;
  event.preventDefault();
  (event.currentTarget as HTMLElement).focus({focusVisible:false});
}

export function ChipMenu({id, anchor, keyboard, close, name, options, value, checked, disabled, choose, menuClass, placement}: ChipChoices & {
  id:string; anchor:HTMLElement; keyboard:boolean; close:(cancel:boolean)=>void;
}) {
  // Folded choices contribute width only during the opening measurement.
  const [measure, measuring] = useState(() => options.some(o => o.collapsed !== undefined));
  const panel = usePicker(() => anchor,close,false,false,placement,menuClass === 'session-projects');
  useLayoutEffect(() => {
    const menu = panel.current!;
    if (measure) { measuring(false); return; }
    (menu.querySelector<HTMLButtonElement>('[aria-checked=true]:enabled') ?? menu.querySelector<HTMLButtonElement>('button:enabled'))?.focus({focusVisible:keyboard});
  },[measure]);
  const expanded = options.some(o => o.expanded);
  useLayoutEffect(() => {
    if (expanded) panel.current?.querySelector('[aria-expanded=true]')?.nextElementSibling?.scrollIntoView({block:'nearest'});
  },[expanded]);
  return <div id={id} ref={panel} data-picker popover="manual" class={menuClass ? `surface-menu ${menuClass}` : "surface-menu"} role="menu" aria-label={name}
    onKeyDown={e=>{
      if ((e.target as Element).closest('.rt-prompt')) return;
      const rows = [...panel.current!.querySelectorAll<HTMLButtonElement>('button:enabled')];
      const index = rows.indexOf(document.activeElement as HTMLButtonElement);
      const target = e.key==='ArrowDown' ? (index+1)%rows.length : e.key==='ArrowUp' ? (index+rows.length-1)%rows.length :
        e.key==='Home' ? 0 : e.key==='End' ? rows.length-1 : -1;
      if(target>=0){e.preventDefault();e.stopPropagation();rows[target]?.focus({focusVisible:true});}
    }}>
    {options.map((o,i)=>{
      if (!measure && o.collapsed) return;
      const row = <RowSurface as="button" type="button" role={o.menuRole === "menuitem" || o.expanded !== undefined ? "menuitem" : checked ? "menuitemcheckbox" : "menuitemradio"} disabled={disabled?.(o.value)} key={o.value}
      aria-checked={o.menuRole === "menuitem" || o.expanded !== undefined ? undefined : checked ? checked.includes(o.value) : o.value===value} aria-expanded={o.expanded}
      data-folded={measure && o.collapsed !== undefined || undefined} title={o.hint !== undefined ? o.hint ?? undefined : o.expanded === undefined ? o.label : undefined} aria-label={o.ariaLabel} onMouseDown={mouseFocus} onClick={()=>{if (!checked && o.expanded === undefined) close(true); choose(o.value);}}>{o.content ?? o.label}</RowSurface>;
      return o.group && options[i-1]?.group !== o.group ? <Fragment key={o.value}>{o.heading ?? <div class="kit-menu-group">{o.group}</div>}{row}</Fragment> : row;
    })}
  </div>;
}

// Ask for geometry only on entry, never while a draft is mounting or
// inventory is arriving. A full label is its own explanation.
function hintClippedChoice(e:PointerEvent) {
  const button = e.currentTarget as HTMLButtonElement;
  const label = button.querySelector<HTMLElement>('.choice-name');
  // Cut at its end, or with its first part on a line out of sight.
  const top = label?.getBoundingClientRect().top ?? 0;
  if (label && [label, ...label.children].some(part => part.scrollWidth > part.clientWidth && part.clientWidth || part.getBoundingClientRect().top < top - 4)) button.title = label.textContent ?? '';
  else button.removeAttribute('title');
}

export function MenuChip(props:ChipChoices) {
  const {name, value, options, mark, label, locked} = props;
  const button = useRef<HTMLButtonElement>(null);
  const [expanded, expand] = useState(false);
  const [menuId] = useState(() => 'choices-' + crypto.randomUUID());
  const keyboard = useRef(false);
  const close = (cancel:boolean) => { expand(false); if (cancel) (!keyboard.current && props.rest?.() || button.current)?.focus({preventScroll:true}); };
  const reveal = (fromKey:boolean) => { keyboard.current=fromKey; expand(!expanded); };
  useKeyInk(button, true, key => key.closest('.composer-foot') ? '--f-label' :
    key.closest('.draft-address') && name === 'Project' ? 'project' : undefined);
  // Their keys show the whole choice, so a hint is needed only where it is cut.
  const said = props.menuClass === 'session-models' || props.menuClass === 'draft-agents';
  const chosen = options.find(o=>o.value===value);
  const current = label ?? chosen?.label ?? value;
  return <>
    <button {...keyFace("surface-chip")} ref={button} disabled={locked || !options.length}
      title={props.hint ?? (said ? undefined : current)}
      onPointerEnter={said && !props.hint ? hintClippedChoice : undefined}
      aria-label={name} aria-haspopup="menu" aria-expanded={expanded}
      aria-controls={expanded ? menuId : undefined} onMouseDown={mouseFocus} onClick={e=>reveal(e.detail===0)} onKeyDown={e=>{
        if(e.key==='ArrowDown' || e.key==='ArrowUp'){e.preventDefault();reveal(true);}
      }}>
      {props.menuClass === 'draft-agents' ? mark : mark && <InKey.Provider value={true}>{mark}</InKey.Provider>}<span class="choice-name">{props.face ?? label ?? chosen?.content ?? current}</span>{keyIcon('chev-down')}
    </button>
    {expanded && button.current && <ChipMenu {...props} id={menuId} anchor={button.current} keyboard={keyboard.current} close={close} />}
  </>;
}
