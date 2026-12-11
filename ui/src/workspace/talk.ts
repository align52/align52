import { holds, recorder } from '../keys.ts';
import { talkKey } from '../page.ts';
import { editableDestination, fieldDestination, type Destination } from '../speech/destination.ts';
import { speechLanding, terminalWords } from '../speech/landing.ts';
import { begin, cancel, end, live, talk } from '../speech/record.ts';
import { engines } from './terminal.ts';

function keyboardDestination(): { kind:'terminal' | 'field'; to:Destination } | undefined {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement)) return;
  if (active.closest('.xterm')) {
    const engine = [...engines.values()].find(e => e.element.contains(active));
    if (!engine) return;
    const term = engine.term;
    return { kind:'terminal', to:{ element:active, caret() {
      const box = engine.element.querySelector('.xterm-screen')!.getBoundingClientRect();
      const buf = term.buffer.active, cell = box.height / term.rows;
      return new DOMRect(box.x + Math.min(buf.cursorX, term.cols-1)*box.width/term.cols,
        box.y + (buf.baseY + buf.cursorY - buf.viewportY)*cell, 0, cell);
    }, insert:words => term.input(terminalWords(words), true) }};
  }
  const reply = active.closest('[data-question]')?.querySelector<HTMLInputElement>('.reply input');
  const field = reply ?? active;
  if (field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement && /^(text|search|tel|url|password|email)$/.test(field.type)) {
    if (field.disabled || field.readOnly) return;
    return { kind:'field', to:fieldDestination(field) };
  }
  if (active.isContentEditable) return { kind:'field', to:editableDestination(active) };
}

let held = false;
export function talkDown(front: boolean, sheet: (ready:(field:HTMLTextAreaElement) => void) => void) {
  if (held || talk.asking || (talk.id && !talk.said)) return;
  held = true;
  const place = front ? keyboardDestination() : undefined;
  if (speechLanding(front, place?.kind ?? 'none') === 'sheet') {
    sheet(field => { if (held) void begin(fieldDestination(field)); });
  } else if (place) {
    if (!place.to.element.contains(document.activeElement)) place.to.element.focus({preventScroll:true});
    void begin(place.to);
  }
}
export function talkUp() {
  if (!held) return;
  held = false;
  end();
}
export function bindTalkKeys(sheet: Parameters<typeof talkDown>[1]) {
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && (held || talk.destination)) {
      held = false;
      cancel();
    } else if (e.key === 'Enter' && live() && talk.latched) end();
    else if (!recorder.on && !e.isComposing && holds(e, talkKey())) {
      if (!e.repeat) talkDown(true, sheet);
    } else return;
    e.preventDefault();
    e.stopImmediatePropagation();
  }, true);
  document.addEventListener('keyup', e => {
    const key = talkKey();
    if (e.code === key.code || (e.key === 'Alt' && key.alt) || (e.key === 'Control' && key.control) ||
        (e.key === 'Meta' && key.meta) || (e.key === 'Shift' && key.shift)) talkUp();
  }, true);
  addEventListener('blur', talkUp);
}
