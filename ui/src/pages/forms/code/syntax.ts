import { stopped } from './markup.ts';

export interface Token { text: string; start: number; end: number; line: number }

const closing = new Map([['(', ')'], ['[', ']'], ['{', '}']]);
const isClosing = new Set(closing.values());

function scan(text: string, comments: 'hash' | 'dash' | 'slash'): { tokens: Token[]; error?: number } {
  const pattern = /(?<space>\s+)|(?<block>\/\*[\s\S]*?(?:\*\/|$))|(?<comment>\/\/|#|--)|(?<quoted>"""[\s\S]*?(?:"""|$)|"(?:[^"\\\r\n]|\\[^\r\n])*"?|'(?:[^'\\\r\n]|\\[^\r\n])*'?|`(?:[^`\\]|\\[\s\S])*`?)|[\p{L}_$][\p{L}\p{N}_$]*|\d+(?:\.\d+)?|\.{3}|=>|[^]/gu;
  const tokens: Token[] = [];
  let line = 1;
  let error: number | undefined;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    const value = match[0], start = match.index, end = start + value.length;
    const here = line;
    line += (value.match(/\r\n?|\n/g) ?? []).length;
    if (match.groups?.space) continue;
    if (match.groups?.block) {
      if (!value.endsWith('*/')) error ??= end;
      continue;
    }
    if (match.groups?.comment &&
        (value === '//' || (comments === 'hash' && value === '#') || (comments === 'dash' && value === '--'))) {
      const restOfLine = /[^\r\n]*/y;
      restOfLine.lastIndex = end;
      restOfLine.exec(text);
      pattern.lastIndex = restOfLine.lastIndex;
      continue;
    }
    if (match.groups?.quoted) {
      const quote = value.startsWith('"""') ? '"""' : value[0]!;
      let backslashes = 0;
      for (let i = value.length - quote.length - 1; value[i] === '\\'; i--) backslashes++;
      if (value.length < quote.length * 2 || !value.endsWith(quote) || backslashes % 2) error ??= end;
    }
    tokens.push({ text: value, start, end, line: here });
  }
  return { tokens, error };
}

export class Syntax {
  readonly text: string;
  readonly tokens: Token[];
  readonly ends = new Map<number, number>();
  private error: { at: number; reason: string } | undefined;

  constructor(text: string, comments: Parameters<typeof scan>[1] = 'slash') {
    this.text = text;
    const { tokens, error } = scan(text, comments);
    this.tokens = tokens;
    const stack: { at: number; end: string }[] = [];
    for (const [at, token] of tokens.entries()) {
      const end = closing.get(token.text);
      if (end) stack.push({ at, end });
      else if (isClosing.has(token.text)) {
        const opener = stack.at(-1);
        if (opener?.end === token.text) {
          this.ends.set(opener.at, at);
          stack.pop();
        } else {
          this.stop(at, `Unexpected ${token.text}.`);
        }
      }
    }
    const last = stack.at(-1);
    if (error !== undefined) this.report(error, 'Unclosed string or comment.');
    if (last) this.report(text.length, `Expected ${last.end}.`);
  }

  get issue() {
    return this.error && stopped(this.text, this.error.at, this.error.reason);
  }

  private report(at: number, reason: string) {
    if (!this.error || at < this.error.at) this.error = { at, reason };
  }

  stop(at: number, reason: string) {
    this.report(this.tokens[at]?.start ?? this.text.length, reason);
  }

  at(i: number) { return this.tokens[i]?.text ?? ''; }
  end(i: number, limit = this.tokens.length) { return this.ends.get(i) ?? limit; }
  next(i: number, limit = this.tokens.length) {
    return closing.has(this.at(i)) ? Math.min(this.end(i, limit) + 1, limit) : i + 1;
  }
  raw(start: number, end: number) {
    if (start >= end) return '';
    return this.text.slice(this.tokens[start]?.start ?? this.text.length, this.tokens[end - 1]?.end ?? this.text.length);
  }

  ranges(start: number, end: number, separators: string[], lineBreak = false) {
    const result: [number, number][] = [];
    let first = start;
    for (let i = start; i < end; i = this.next(i, end)) {
      if (lineBreak && i > first && this.tokens[i]!.line > this.tokens[i - 1]!.line) {
        result.push([first, i]);
        first = i;
      }
      if (separators.includes(this.at(i))) {
        if (first < i) result.push([first, i]);
        first = i + 1;
      }
    }
    if (first < end) result.push([first, end]);
    return result;
  }

  find(start: number, end: number, values: readonly string[]) {
    for (let i = start; i < end; i = this.next(i, end)) {
      if (values.includes(this.at(i))) return i;
    }
    return end;
  }
}

export const identifier = (value: string) => /^[\p{L}_$][\p{L}\p{N}_$]*$/u.test(value);
export const unquote = (value: string) =>
  value.startsWith('[') && value.endsWith(']') ? value.slice(1, -1) :
  /^["'`].*["'`]$/s.test(value) ? value.slice(1, -1) : value;
