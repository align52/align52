// New session › Sandbox image picker: a MenuChip-family popover menu (usePicker + RowSurface)
// listing remembered images (Last used, then Saved), the four ready images (deduplicated),
// and "Other image…" which turns the last row into an inline validated Image field.
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { Project } from '../../../core/proto/protocol.ts';
import { Field } from '../kit/index.ts';
import { Key as ActionKey, keyFace, useKeyInk } from '../kit/key.tsx';
import { RowSurface } from '../kit/rows.tsx';
import { usePicker, type PickerPlacement } from '../picker.ts';
import { Refused } from '../signs/index.tsx';
import { I, keyIcon } from '../ui.tsx';
import { taking } from './form.tsx';
import { sandboxReach, sandboxImageOptions, validateSandboxImage } from './sandbox.ts';

function mouseFocus(event: MouseEvent) {
  if (event.button !== 0) return;
  event.preventDefault();
  taking(event);
}

function SandboxImagePopover({
  id,
  anchor,
  keyboard,
  close,
  project,
  value,
  editing,
  setEditing,
  choose,
  placement,
}: {
  id: string;
  anchor: HTMLButtonElement;
  keyboard: boolean;
  close: (cancel: boolean) => void;
  project: Project;
  value: string;
  editing: boolean;
  setEditing: (on: boolean) => void;
  choose: (image: string) => void;
  placement?: PickerPlacement;
}) {
  const panel = usePicker(() => anchor, close, false, true, placement);
  const inputRef = useRef<HTMLInputElement>(null);
  const options = sandboxImageOptions(project);
  const [inputId] = useState(() => 'sb-image-input-' + crypto.randomUUID());
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');

  useLayoutEffect(() => {
    const menu = panel.current!;
    (menu.querySelector<HTMLButtonElement>(':scope > button[aria-checked=true]:enabled')
      ?? menu.querySelector<HTMLButtonElement>(':scope > button:enabled'))?.focus({ focusVisible: keyboard });
  }, []);

  useLayoutEffect(() => {
    if (!editing) return;
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    input.select();
    panel.current!.scrollTop = panel.current!.scrollHeight;
  }, [editing]);

  const openCustom = () => {
    const known = options.some((o) => o.image === value);
    setDraft(known ? '' : value);
    setError('');
    setEditing(true);
  };

  const commitCustom = () => {
    const checked = validateSandboxImage(draft);
    if ('error' in checked) {
      setError(checked.error);
      inputRef.current?.focus();
      return;
    }
    setError('');
    choose(checked.image);
    close(true);
  };

  return (
    <div
      id={id}
      ref={panel}
      data-picker
      popover="manual"
      class="surface-menu sb-image-menu"
      role="menu"
      aria-label="Sandbox image"
      onKeyDown={(e) => {
        if ((e.target as HTMLElement | null)?.tagName === 'INPUT') return;
        const rows = [...panel.current!.querySelectorAll<HTMLButtonElement>(':scope > button:enabled')];
        if (!rows.length) return;
        const index = rows.indexOf(document.activeElement as HTMLButtonElement);
        const target = e.key === 'ArrowDown' ? (index + 1) % rows.length
          : e.key === 'ArrowUp' ? (index + rows.length - 1) % rows.length
          : e.key === 'Home' ? 0
          : e.key === 'End' ? rows.length - 1
          : -1;
        if (target >= 0) {
          e.preventDefault();
          e.stopPropagation();
          rows[target]?.focus({ focusVisible: true });
        }
      }}
    >
      {options.map((o) => {
        const selected = !editing && o.image === value;
        return (
          <RowSurface
            as="button"
            type="button"
            role="menuitemradio"
            key={o.image}
            aria-checked={selected}
            title={o.image}
            onMouseDown={mouseFocus}
            onClick={() => {
              choose(o.image);
              close(true);
            }}
          >
            <span class="sb-image-row">
              <span class="sb-image-check" aria-hidden="true">{selected && <I n="check" />}</span>
              <span class="sb-image-name">{o.image}</span>
              <span class="sb-image-note">{o.note}</span>
            </span>
          </RowSurface>
        );
      })}
      {error && <div class="sb-image-validation"><Refused class="sb-image-err">{error}</Refused></div>}
      {editing ? (
        <RowSurface as="div" class="sb-image-edit">
          <div class="sb-image-edit-row">
            <label class="sb-image-label" htmlFor={inputId}>Image</label>
            <Field
              id={inputId}
              inputRef={inputRef}
              face="code"
              class="sb-image-field"
              inputClass="sb-image-input"
              hint="Image"
              placeholder="Image name"
              maxLength={256}
              value={draft}
              refused={!!error}
              onInput={(v) => {
                setDraft(v);
                if (error) setError('');
              }}
              onKeyDown={(e) => {
                if (e.isComposing) return;
                if (e.key === 'Enter') {
                  e.preventDefault();
                  e.stopPropagation();
                  commitCustom();
                }
              }}
            />
            <ActionKey type="button" rank="ordinary" onMouseDown={mouseFocus} onClick={commitCustom}>
              Use image
            </ActionKey>
          </div>
        </RowSurface>
      ) : (
        <RowSurface
          as="button"
          type="button"
          role="menuitem"
          class="sb-image-other"
          onMouseDown={mouseFocus}
          onClick={openCustom}
        >
          <span class="sb-image-row">
            <span class="sb-image-check" aria-hidden="true" />
            <span class="sb-image-other-label">Other image…</span>
          </span>
        </RowSurface>
      )}
      <div class="sb-image-reach" data-stays><span>Sandboxes can reach</span><span>{sandboxReach(project.sandbox_network)}</span></div>
    </div>
  );
}

export function SandboxImageMenu({
  project,
  value,
  choose,
  placement,
  locked,
  rest,
}: {
  /** Where the caret rests once a list the pointer opened is done with. */
  rest?: () => HTMLElement | null | undefined;
  project: Project;
  value: string;
  choose: (image: string) => void;
  placement?: PickerPlacement;
  /** Shown as chosen, and no longer chosen here: the New session menu while its agent signs in. */
  locked?: boolean;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const [expanded, expand] = useState(false);
  const [editing, setEditing] = useState(false);
  const [menuId] = useState(() => 'sb-images-' + crypto.randomUUID());
  const keyboard = useRef(false);
  const close = (cancel: boolean) => {
    expand(false);
    setEditing(false);
    if (cancel) (!keyboard.current && rest?.() || button.current)?.focus({ preventScroll: true });
  };
  const reveal = (fromKey: boolean) => {
    keyboard.current = fromKey;
    if (expanded) {
      expand(false);
      setEditing(false);
    } else {
      expand(true);
    }
  };
  useKeyInk(button, true, '--f-code');
  return (
    <>
      <button
        {...keyFace('surface-chip sb-image-chip')}
        ref={button}
        onPointerEnter={(e) => {
          const name = e.currentTarget.firstElementChild!;
          if (name.scrollWidth > name.clientWidth) e.currentTarget.title = value;
          else e.currentTarget.removeAttribute('title');
        }}
        disabled={locked}
        aria-label="Sandbox image"
        aria-haspopup="menu"
        aria-expanded={expanded}
        aria-controls={expanded ? menuId : undefined}
        onMouseDown={mouseFocus}
        onClick={(e) => reveal(e.detail === 0)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            reveal(true);
          }
        }}
      >
        <span class="choice-name sb-image-name">
          {value}
        </span>
        {keyIcon('chev-down')}
      </button>
      {expanded && button.current && (
        <SandboxImagePopover
          id={menuId}
          anchor={button.current}
          placement={placement}
          keyboard={keyboard.current}
          close={close}
          project={project}
          value={value}
          editing={editing}
          setEditing={setEditing}
          choose={choose}
        />
      )}
    </>
  );
}
