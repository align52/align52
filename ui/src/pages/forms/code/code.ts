import { escape, group, source, still, type Renderer } from './markup.ts';

const extensions = {
  JavaScript: ['js', 'mjs', 'cjs'],
  TypeScript: ['ts', 'mts', 'cts'],
  Python: ['py', 'pyi'],
  Rust: ['rs'],
  Go: ['go'],
  Ruby: ['rb'],
  Shell: ['sh', 'bash', 'zsh', 'fish'],
  C: ['c', 'h'],
  'C++': ['cc', 'cpp', 'cxx', 'hh', 'hpp', 'hxx'],
  'C#': ['cs'],
  Java: ['java'],
  Kotlin: ['kt', 'kts'],
  Swift: ['swift'],
  PHP: ['php'],
  JSON: ['json', 'jsonc'],
  YAML: ['yml', 'yaml'],
  CSS: ['css', 'scss'],
  SQL: ['sql'],
  TOML: ['toml'],
  Lua: ['lua'],
};

export const codeExtensions = Object.values(extensions).flat()
  .filter((ext) => ext !== 'sql');
const hashComments = new Set(['Python', 'Ruby', 'Shell', 'YAML', 'TOML', 'PHP']);
const dashComments = new Set(['SQL', 'Lua']);
const keyword = new Set((
  'as assert async await break case catch class const continue def defer do else elif enum except export extends false finally fn for foreach from func function go guard if impl import in interface let loop macro match mod mut namespace new nil none not null of or package pass private pub public raise range record ref return select self static struct super switch this throw trait true try type typeof undefined union unsafe use using val var void where while with yield ' +
  'abstract and any boolean bool char double f32 f64 float i16 i32 i64 i8 int is long never number object short sizeof str string u16 u32 u64 u8 unknown usize ' +
  'create table alter drop references values insert update delete constraint primary foreign join where select order by group'
).split(' '));

function language(file: string, text = '') {
  const ext = file.toLowerCase().split('.').at(-1) ?? '';
  const byExtension = Object.entries(extensions).find(([, list]) => list.includes(ext))?.[0];
  if (byExtension) return byExtension;
  const firstLine = text.split('\n', 1)[0] ?? '';
  if (firstLine.startsWith('#!')) {
    if (/python/i.test(firstLine)) return 'Python';
    if (/ruby/i.test(firstLine)) return 'Ruby';
    if (/(?:bash|zsh|fish|\/sh)\b/i.test(firstLine)) return 'Shell';
    if (/node\b/i.test(firstLine)) return 'JavaScript';
  }
  return '';
}

const colored = (kind: string, text: string) => `<span class="forms-code-${kind}">${escape(text)}</span>`;

function highlight(text: string, lang: string, state: { block: string }): string {
  if (!lang || text.length > 12000) return escape(text);
  const tokens = /(?<comment>\/\*|\/\/|#|--)|(?<quoted>"""|'''|"(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?|`(?:[^`\\]|\\.)*`?)|(?<number>\b\d[\w.]*)|[\p{L}_$][\p{L}\p{N}_$]*|[^]/gu;
  let markup = '';
  while (tokens.lastIndex < text.length) {
    if (state.block) {
      const first = tokens.lastIndex;
      const end = text.indexOf(state.block, first);
      tokens.lastIndex = end < 0 ? text.length : end + state.block.length;
      markup += colored(state.block === '*/' ? 'comment' : 'literal', text.slice(first, tokens.lastIndex));
      if (end < 0) break;
      state.block = '';
      continue;
    }
    const token = tokens.exec(text);
    if (!token) break;
    const value = token[0];
    if (value === '/*' && !hashComments.has(lang)) {
      markup += colored('comment', value);
      state.block = '*/';
    } else if ((value === '//' && !['Python', 'Ruby', 'Shell', 'YAML', 'TOML'].includes(lang)) ||
      (value === '#' && hashComments.has(lang)) || (value === '--' && dashComments.has(lang))) {
      markup += colored('comment', text.slice(token.index));
      break;
    } else if (token.groups?.quoted || token.groups?.number) {
      markup += colored('literal', value);
      if ((value === '"""' || value === "'''") && lang === 'Python') state.block = value;
    } else if (keyword.has(lang === 'SQL' ? value.toLowerCase() : value) || /^(True|False|None)$/.test(value)) {
      markup += colored('keyword', value);
    } else {
      markup += escape(value);
    }
  }
  return markup;
}

function codeRow(number: string, content: string, change = '') {
  return `<li class="forms-code-line${change ? ' forms-code-' + change : ''}"><span class="forms-code-line-number">${number}</span><code>${content || ' '}</code></li>`;
}

export const excerpt: Renderer = (input) => {
  const text = source(input);
  const lang = language(input.file, text);
  const first = Number.isSafeInteger(input.firstLine) && input.firstLine! > 0 ? input.firstLine! : 1;
  const lines = text.split(/\r\n?|\n/);
  if (lines.at(-1) === '') lines.pop();
  const state = { block: '' };
  return still(input,
    `<ol class="forms-code-lines" aria-label="${escape(lang || 'Source')} lines">${lines.map((line, i) => codeRow(String(first + i), highlight(line, lang, state))).join('')}</ol>`);
};

export const diff: Renderer = (input) => {
  const text = source(input);
  const lines = text.split(/\r\n?|\n/);
  if (lines.at(-1) === '') lines.pop();
  const files: string[] = [];
  let changes: string[] = [];
  let file = '';
  let oldLine = 0, newLine = 0, oldLeft = 0, newLeft = 0;
  let lang = '';
  let issue: string | undefined;
  let hunk = false;
  const oldState = { block: '' }, newState = { block: '' };
  const noNumbers = '<span></span><span></span>';
  const error = (line: number, reason: string) => { issue ??= `Parsing stopped at line ${line}. ${reason}`; };
  const finishHunk = (line: number) => {
    if (oldLeft || newLeft) error(line, 'Incomplete hunk.');
    hunk = false;
    oldLeft = newLeft = 0;
  };
  const finishFile = () => {
    if (changes.length) files.push(group(file || 'Changes', `<ol class="forms-code-lines" aria-label="Unified diff">${changes.join('')}</ol>`));
    changes = [];
  };
  for (const [i, line] of lines.entries()) {
    const oldFile = line.startsWith('--- ') && lines[i + 1]?.startsWith('+++ ');
    if (line.startsWith('diff --git ') || (oldFile && (!hunk || (!oldLeft && !newLeft)))) {
      finishHunk(i + 1);
      finishFile();
      if (oldFile) file = line.slice(4).split('\t')[0]!.replace(/^a\//, '');
      continue;
    }
    if (!hunk && line.startsWith('+++ ')) {
      const path = line.slice(4).split('\t')[0]!;
      if (path !== '/dev/null') file = path.replace(/^b\//, '');
      lang = language(file);
      continue;
    }
    if (line.startsWith('@@')) {
      finishHunk(i + 1);
      const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?:.*)$/.exec(line);
      if (!header) { error(i + 1, 'Expected a unified hunk header.'); continue; }
      oldLine = Number(header[1]); newLine = Number(header[3]);
      oldLeft = Number(header[2] ?? 1); newLeft = Number(header[4] ?? 1);
      if (![oldLine, newLine, oldLeft, newLeft].every(Number.isSafeInteger)) {
        error(i + 1, 'Expected line numbers and counts.');
        oldLeft = newLeft = 0;
        continue;
      }
      oldState.block = newState.block = '';
      hunk = true;
      changes.push(codeRow(noNumbers, escape(line), 'hunk'));
      continue;
    }
    if (hunk && line.startsWith('\\ No newline')) {
      changes.push(codeRow(noNumbers, escape(line)));
      continue;
    }
    const sign = line[0];
    if (hunk && (sign === ' ' || sign === '-' || sign === '+')) {
      const hasOld = sign !== '+', hasNew = sign !== '-';
      if ((hasOld && !oldLeft) || (hasNew && !newLeft)) {
        error(i + 1, 'Hunk line count exceeded.');
        continue;
      }
      const oldCode = hasOld ? highlight(line.slice(1), lang, oldState) : '';
      const newCode = hasNew ? highlight(line.slice(1), lang, newState) : '';
      const number = `<span>${hasOld ? oldLine++ : ''}</span><span>${hasNew ? newLine++ : ''}</span>`;
      if (hasOld) oldLeft--;
      if (hasNew) newLeft--;
      changes.push(codeRow(number, escape(sign) + (hasNew ? newCode : oldCode),
        sign === '+' ? 'added' : sign === '-' ? 'removed' : ''));
      continue;
    }
    if (hunk) error(i + 1, 'Expected a context, added or removed line.');
    if (line.trim()) changes.push(codeRow(noNumbers, escape(line), 'hunk'));
  }
  finishHunk(lines.length + 1);
  finishFile();
  return still(input, files.join(''), issue);
};
