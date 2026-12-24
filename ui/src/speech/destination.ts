import { into } from '../way.ts';

export type Field = HTMLTextAreaElement | HTMLInputElement;
export interface Destination {
  element: HTMLElement;
  caret(): DOMRect;
  insert(words: string): void;
}

// Native form controls do not expose a DOM Range. Lay out their text with the
// same font, wrapping width and padding, including text after the caret.
function fieldCaret(el: Field) {
  const box = el.getBoundingClientRect(), style = getComputedStyle(el);
  const mirror = document.createElement('div'), single = el instanceof HTMLInputElement;
  for (const prop of ['font-family','font-size','font-weight','font-style','line-height','letter-spacing','word-spacing',
    'text-indent','text-align','direction','tab-size','padding','word-break','overflow-wrap','text-transform']) {
    mirror.style.setProperty(prop, style.getPropertyValue(prop));
  }
  Object.assign(mirror.style, { position:'fixed', visibility:'hidden', pointerEvents:'none', boxSizing:'border-box',
    width:el.clientWidth+'px', left:box.left + el.clientLeft - el.scrollLeft+'px',
    top:box.top + el.clientTop - el.scrollTop+'px', whiteSpace:single ? 'pre' : 'pre-wrap' });
  const value = single && el.type === 'password' ? '•'.repeat(el.value.length) : el.value;
  const text = document.createTextNode(value + '\u200b');
  mirror.append(text);
  document.body.append(mirror);
  const range = document.createRange();
  range.setStart(text, el.selectionStart ?? el.value.length);
  range.collapse(true);
  const rect = range.getBoundingClientRect();
  mirror.remove();
  return single ? new DOMRect(rect.x, box.y + (box.height - rect.height)/2, 0, rect.height) : rect;
}

export function fieldDestination(el: Field): Destination {
  return { element:el, caret:() => fieldCaret(el), insert(words) {
    const { text, caret } = into(el.value, el.selectionStart ?? el.value.length, el.selectionEnd ?? el.value.length, words);
    el.value = text;
    if (el.selectionStart !== null) el.setSelectionRange(caret, caret);
    el.dispatchEvent(new Event('input', { bubbles:true }));
  }};
}

export function editableDestination(el: HTMLElement): Destination {
  const selection = el.ownerDocument.getSelection();
  const range = selection?.rangeCount && el.contains(selection.anchorNode) ?
    selection.getRangeAt(0).cloneRange() : document.createRange();
  if (!el.contains(range.commonAncestorContainer)) { range.selectNodeContents(el); range.collapse(false); }
  return { element:el, caret() {
    const start = range.cloneRange();
    start.collapse(true);
    const rect = start.getBoundingClientRect();
    if (rect.height) return rect;
    const node = start.startContainer;
    return (node instanceof Element ? node : node.parentElement)?.getBoundingClientRect() ?? el.getBoundingClientRect();
  }, insert(words) {
    // Use the editor's native input path so note structure, undo and autosave
    // see the same edit as typing. Keep the range the talk key selected.
    const before = range.cloneRange(), after = range.cloneRange();
    before.selectNodeContents(el); before.setEnd(range.startContainer, range.startOffset);
    after.selectNodeContents(el); after.setStart(range.endContainer, range.endOffset);
    const left = before.toString(), right = after.toString();
    const {text} = into(left + right, left.length, left.length, words);
    el.focus({preventScroll:true});
    selection?.removeAllRanges(); selection?.addRange(range);
    document.execCommand('insertText', false, text.slice(left.length, text.length - right.length));
  }};
}
