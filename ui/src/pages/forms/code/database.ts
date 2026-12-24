import { CELL } from '../../../kit/dither.ts';
import { FIBRES, fibrePath, type Course } from '../../../kit/thread.ts';
import { excerpt } from './code.ts';
import { escape, group, namePieces, row, rows, source, still, type PageInput } from './markup.ts';
import { identifier, Syntax, unquote } from './syntax.ts';

interface Column {
  name: string;
  type: string;
  key?: boolean;
}
interface Table { name: string; columns: Column[] }
interface Relation { from: string; to: string; field: string; target: string }
type Dialect = 'sql' | 'prisma' | 'dbml';

function qualified(s: Syntax, start: number, end: number) {
  const segments: string[] = [];
  let i = start;
  while (i < end) {
    const token = s.at(i);
    if (!identifier(token) && !/^["'`\[]/.test(token)) break;
    const next = s.next(i, end);
    segments.push(unquote(s.raw(i, next)));
    i = next;
    if (s.at(i) !== '.') break;
    i++;
  }
  return { segments, next: i, name: segments.join('.') };
}

const sqlConstraints = new Set(['PRIMARY', 'FOREIGN', 'CONSTRAINT', 'UNIQUE', 'CHECK', 'EXCLUDE', 'KEY', 'INDEX']);
const sqlModifiers = new Set([...sqlConstraints, 'REFERENCES', 'DEFAULT', 'NOT', 'NULL', 'GENERATED', 'COLLATE', 'AUTO_INCREMENT', 'COMMENT']);

function sqlFields(s: Syntax, table: string, start: number, end: number, relations: Relation[], keys: Set<string>) {
  const columns = [];
  for (const [first, last] of s.ranges(start, end, [','])) {
    const keyword = s.at(first).toUpperCase();
    const constraint = sqlConstraints.has(keyword);
    const field = qualified(s, first, last);
    let at = field.next;
    while (at < last && !sqlModifiers.has(s.at(at).toUpperCase())) at = s.next(at, last);
    if (!constraint && field.name && at > field.next) {
      columns.push({ name: field.name, type: s.raw(field.next, at) });
    } else if (!constraint) {
      s.stop(at, 'Expected a column name and type.');
    }
    const find = (from: number, word: string) => {
      for (let i = from; i < last; i = s.next(i, last)) if (s.at(i).toUpperCase() === word) return i;
      return last;
    };
    const primary = find(first, 'PRIMARY');
    if (primary < last) {
      if (!constraint) keys.add(field.name);
      else if (s.at(primary + 2) === '(') {
        for (const [a, b] of s.ranges(primary + 3, s.end(primary + 2, last), [',']))
          keys.add(qualified(s, a, b).name);
      }
    }
    const ref = find(first, 'REFERENCES');
    if (ref === last) continue;
    const target = qualified(s, ref + 1, last);
    const targetColumns = s.at(target.next) === '('
      ? s.raw(target.next + 1, s.end(target.next, last)) : '';
    const key = find(first, 'KEY') + 1;
    const fields = constraint && s.at(key) === '(' ? s.raw(key + 1, s.end(key, last)) : field.name;
    if (target.name) relations.push({ from: table, field: fields, to: target.name, target: targetColumns });
    else s.stop(ref + 1, 'Expected a referenced table.');
  }
  return columns;
}

function readSql(s: Syntax, relations: Relation[]): Table[] {
  const tables = [];
  const keys = new Map<string, Set<string>>();
  const tableKeys = (name: string) => {
    const found = keys.get(name) ?? new Set<string>();
    keys.set(name, found);
    return found;
  };
  const end = s.tokens.length;
  for (let i = 0; i < end; i = s.next(i)) {
    const command = s.at(i).toUpperCase();
    if (command === 'ALTER' && s.at(i + 1).toUpperCase() === 'TABLE') {
      const first = s.at(i + 2).toUpperCase() === 'ONLY' ? i + 3 : i + 2;
      const table = qualified(s, first, end);
      const semi = s.find(table.next, end, [';']);
      if (s.at(table.next).toUpperCase() === 'ADD' && sqlConstraints.has(s.at(table.next + 1).toUpperCase())) {
        sqlFields(s, table.name, table.next + 1, semi, relations, tableKeys(table.name));
      }
      i = semi;
      continue;
    }
    if (command !== 'CREATE') continue;
    let at = i + 1;
    if (['TEMP', 'TEMPORARY', 'UNLOGGED'].includes(s.at(at).toUpperCase())) at++;
    if (s.at(at).toUpperCase() !== 'TABLE') continue;
    at++;
    if (s.raw(at, at + 3).toUpperCase().replace(/\s+/g, ' ') === 'IF NOT EXISTS') at += 3;
    const table = qualified(s, at, end);
    if (!table.name || s.at(table.next) !== '(') {
      s.stop(table.next, 'Expected a table name and column list.');
      continue;
    }
    const close = s.end(table.next);
    const columns = sqlFields(s, table.name, table.next + 1, close, relations, tableKeys(table.name));
    tables.push({ name: table.name, columns });
    i = close;
  }
  return tables.map(({ name, columns }) => ({ name, columns: columns.map(c => ({ ...c, key: keys.get(name)?.has(c.name) })) }));
}

function relationAttributes(s: Syntax, start: number, end: number, key: string) {
  for (let i = start; i < end; i = s.next(i, end)) {
    if (s.at(i) === key && s.at(i + 1) === ':' && s.at(i + 2) === '[') {
      return s.raw(i + 3, s.end(i + 2, end));
    }
  }
  return '';
}

function readPrisma(s: Syntax, relations: Relation[]): Table[] {
  const tables = [];
  const implicit: Relation[] = [];
  const end = s.tokens.length;
  for (let i = 0; i < end; i = s.next(i)) {
    if (s.at(i) !== 'model' && s.at(i) !== 'view') continue;
    const name = s.at(i + 1);
    const open = i + 2;
    if (!identifier(name) || s.at(open) !== '{') { s.stop(open, 'Expected a model name and body.'); continue; }
    const close = s.end(open);
    const columns = [];
    const composite = new Set<string>();
    for (const [a, b] of s.ranges(open + 1, close, [';'], true)) {
      if (s.at(a) === '@' && s.at(a + 1) === '@' && s.at(a + 2) === 'id') {
        const keys = s.find(a + 3, b, ['[']);
        if (keys < b) for (const [i] of s.ranges(keys + 1, s.end(keys, b), [','])) composite.add(s.at(i));
      }
      if (s.at(a) === '@' && s.at(a + 1) === '@') continue;
      const field = s.at(a), type = s.at(a + 1);
      if (!identifier(field) || !identifier(type)) { s.stop(a + 1, 'Expected a field name and type.'); continue; }
      const attr = s.find(a + 2, b, ['@']);
      columns.push({ name: field, type: s.raw(a + 1, attr), key: /@id\b/.test(s.raw(attr, b)) });
      const link = { from: name, field, to: type, target: '' };
      const relation = s.find(attr, b, ['relation']);
      if (s.at(relation + 1) === '(') {
        const last = s.end(relation + 1, b);
        const foreignKey = relationAttributes(s, relation + 2, last, 'fields');
        const target = relationAttributes(s, relation + 2, last, 'references');
        if (foreignKey || target) {
          relations.push({ from: name, field: foreignKey || field, to: type, target });
          continue;
        }
      }
      implicit.push(link);
    }
    tables.push({ name, columns: columns.map((c) => ({ ...c, key: c.key || composite.has(c.name) })) });
    i = close;
  }
  const names = new Set(tables.map((table) => table.name));
  const links = new Set(relations.map(({ from, to }) => [from, to].sort().join('\0')));
  for (const link of implicit) {
    const key = [link.from, link.to].sort().join('\0');
    if (!names.has(link.to) || links.has(key)) continue;
    relations.push(link);
    links.add(key);
  }
  return tables;
}

function dbmlRef(s: Syntax, start: number, end: number, relations: Relation[], inline?: { table: string; column: string }) {
  const operator = s.find(start, end, ['<', '>', '-', '<>']);
  if (operator === end) { s.stop(end, 'Expected a DBML reference.'); return; }
  const endpoint = (from: number, to: number) => {
    const { segments, next } = qualified(s, from, to);
    const field = s.at(next) === '('
      ? s.raw(next + 1, s.end(next, to)) : segments.pop() ?? '';
    return { table: segments.join('.'), column: field };
  };
  const left = inline ?? endpoint(start, operator);
  const manyToMany = s.at(operator) === '<' && s.at(operator + 1) === '>';
  const right = endpoint(operator + (manyToMany ? 2 : 1), end);
  if (!left.table || !right.table) { s.stop(operator + 1, 'Expected a referenced table and field.'); return; }
  const [from, to] = s.at(operator) === '<' && !manyToMany ? [right, left] : [left, right];
  relations.push({ from: from.table, field: from.column, to: to.table, target: to.column });
}

function readDbml(s: Syntax, relations: Relation[]): Table[] {
  const tables = [];
  const tableNames = new Map<string, string>();
  const end = s.tokens.length;
  for (let i = 0; i < end; i = s.next(i)) {
    const keyword = s.at(i).toLowerCase();
    if (keyword !== 'ref' && keyword !== 'table') continue;
    const line = s.tokens[i]!.line;
    if (keyword === 'ref') {
      let last = i + 1;
      while (last < end && s.tokens[last]!.line === line && s.at(last) !== ';' && s.at(last) !== '{') last = s.next(last);
      if (s.at(last) === '{') {
        dbmlRef(s, last + 1, s.end(last), relations);
        i = s.end(last);
      } else {
        const colon = s.find(i + 1, last, [':']);
        if (colon < last) dbmlRef(s, colon + 1, last, relations);
        else s.stop(last, 'Expected a DBML reference.');
        i = last - 1;
      }
      continue;
    }
    const table = qualified(s, i + 1, end);
    let open = table.next;
    if (s.at(open).toLowerCase() === 'as') {
      tableNames.set(unquote(s.at(open + 1)), table.name);
      open += 2;
    }
    if (s.at(open) === '[') open = s.next(open);
    if (!table.name || s.at(open) !== '{') { s.stop(open, 'Expected a table name and body.'); continue; }
    const close = s.end(open);
    const columns = [];
    const composite = new Set<string>();
    for (const [a, b] of s.ranges(open + 1, close, [';', ','], true)) {
      if (s.at(a).toLowerCase() === 'indexes' && s.at(a + 1) === '{') {
        for (const [first, last] of s.ranges(a + 2, s.end(a + 1, b), [';'], true)) {
          if (!/\b(?:pk|primary key)\b/i.test(s.raw(first, last))) continue;
          if (s.at(first) === '(') {
            for (const [i, j] of s.ranges(first + 1, s.end(first, last), [',']))
              composite.add(qualified(s, i, j).name);
          } else composite.add(qualified(s, first, last).name);
        }
      }
      if (['indexes', 'checks', 'note'].includes(s.at(a).toLowerCase())) continue;
      const field = qualified(s, a, b);
      let attr = s.find(field.next, b, ['[']);
      // An empty bracket pair belongs to a PostgreSQL array type.
      while (attr < b && s.at(attr + 1) === ']') attr = s.find(s.next(attr, b), b, ['[']);
      if (!field.name || attr === field.next) { s.stop(field.next, 'Expected a column name and type.'); continue; }
      columns.push({
        name: field.name,
        type: s.raw(field.next, attr),
        key: /\b(?:pk|primary key)\b/i.test(s.raw(attr, b)),
      });
      const closeAttrs = s.end(attr, b);
      const ref = s.find(attr + 1, closeAttrs, ['ref']);
      if (s.at(ref + 1) === ':') {
        const stop = s.find(ref + 2, closeAttrs, [',']);
        dbmlRef(s, ref + 2, stop, relations, { table: table.name, column: field.name });
      }
    }
    tables.push({
      name: table.name,
      columns: columns.map((c) => ({ ...c, key: c.key || composite.has(c.name) })),
    });
    i = close;
  }
  for (const relation of relations) {
    relation.from = tableNames.get(relation.from) ?? relation.from;
    relation.to = tableNames.get(relation.to) ?? relation.to;
  }
  return tables;
}

function resolveRelations(tables: Table[], relations: Relation[]) {
  const full = new Set(tables.map(({ name }) => name));
  const short = new Map<string, string>();
  for (const { name } of tables) {
    const key = name.split('.').at(-1)!;
    short.set(key, short.has(key) ? '' : name);
  }
  const lookup = (name: string) => full.has(name) ? name : short.get(name) || name;
  return relations.map((link) => ({ ...link, from: lookup(link.from), to: lookup(link.to) }));
}

function relationDrawing(tables: Table[], relations: Relation[]) {
  if (!tables.length) return '';
  const targets = new Map(tables.map((t) => [t.name, new Set<string>()]));
  const fields = new Map(
    tables.map((t) => [t.name, new Map(t.columns.filter((c) => c.key).map((c) => [c.name, 'PK']))]),
  );
  for (const { from, to, field, target } of relations) {
    if (from !== to && targets.has(to)) targets.get(from)?.add(to);
    for (const [name, names, role] of [
      [from, field, 'FK'],
      [to, target, 'KEY'],
    ] as const) {
      const list = fields.get(name);
      for (const token of names.split(',')) {
        const key = unquote(token.trim());
        if (key && list && !list.has(key)) list.set(key, role);
      }
    }
  }
  // Place sources first, moving their targets to later columns. A cycle
  // starts a column at its first remaining table and retains the return edge.
  const remaining = new Set(targets.keys());
  const rank = new Map<string, number>();
  while (remaining.size) {
    const incoming = new Set([...remaining].flatMap((n) => [...targets.get(n)!]));
    const first = [...remaining].find((n) => !incoming.has(n)) ?? remaining.values().next().value!;
    remaining.delete(first);
    for (const next of targets.get(first)!)
      if (remaining.has(next)) rank.set(next, Math.max(rank.get(next) ?? 0, (rank.get(first) ?? 0) + 1));
  }
  const pad = 4 * CELL,
    row = 5 * CELL,
    gap = 12 * CELL;
  const w = Math.min(
    68 * CELL,
    Math.max(
      32 * CELL,
      ...tables.map(
        (t) =>
          Math.max(t.name.length, ...[...fields.get(t.name)!.keys()].map((n) => n.length + 4)) * 2 * CELL +
          2 * pad,
      ),
    ),
  );
  const bottom = new Map<number, number>();
  const boxes = new Map(
    tables.map((t) => {
      const col = rank.get(t.name) ?? 0,
        y = bottom.get(col) ?? pad;
      const keys = [...fields.get(t.name)!];
      const h = (keys.length + 1) * row + 2 * CELL;
      bottom.set(col, y + h + pad);
      return [t.name, { x: pad + col * (w + gap), y, h, keys }];
    }),
  );
  const endpoint = (box: NonNullable<ReturnType<typeof boxes.get>>, key: string) => {
    const i = box.keys.findIndex(([k]) => k === unquote(key.split(',')[0]!.trim()));
    return box.y + CELL + row * (i + 1.5);
  };
  const links = relations
    .map((r) => {
      const a = boxes.get(r.from),
        b = boxes.get(r.to);
      if (!a || !b) return '';
      const start = { x: a.x + w, y: endpoint(a, r.field) },
        end = { x: b.x, y: endpoint(b, r.target) };
      const thread: Course = {
        a: start,
        b: end,
        c1: { x: start.x + gap / 2, y: start.y },
        c2: { x: end.x - gap / 2, y: end.y },
      };
      return (
        '<g class="kit-thread">' +
        FIBRES.map((f) => `<path d="${fibrePath(thread, f)}" style="--light:${f.light}"></path>`).join('') +
        `<rect x="${end.x - CELL / 2}" y="${end.y - CELL / 2}" width="${CELL}" height="${CELL}"></rect></g>`
      );
    })
    .join('');
  const nodes = [...boxes]
    .map(([name, b]) => {
      const label = (txt: string, i: number, cls: string) => {
        const max = Math.floor((w - pad * 2) / (2 * CELL));
        const shown = txt.length > max ? txt.slice(0, max - 1) + '…' : txt;
        return `<text class="${cls}" x="${b.x + 2 * CELL}" y="${b.y + CELL + row * (i + 0.5)}"><title>${escape(txt)}</title>${escape(shown)}</text>`;
      };
      return `<g class="forms-code-entity"><rect x="${b.x}" y="${b.y}" width="${w}" height="${b.h}"></rect>${label(name, 0, 'entity-name')}${b.keys.map(([k, role], i) => label(role + '  ' + k, i + 1, 'entity-field')).join('')}</g>`;
    })
    .join('');
  const width = 2 * pad + w + Math.max(0, ...rank.values()) * (w + gap),
    height = Math.max(...bottom.values());
  return `<div class="forms-code-diagram"><svg class="forms-code-entities" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="Table relationships">${links}${nodes}</svg></div>`;
}

function database(input: PageInput, dialect: Dialect) {
  const s = new Syntax(source(input), dialect === 'sql' ? 'dash' : 'slash');
  const links: Relation[] = [];
  const tables = { sql: readSql, prisma: readPrisma, dbml: readDbml }[dialect](s, links);
  if (dialect === 'sql' && !tables.length && !s.issue) return excerpt(input);
  const named = namePieces(tables, (t) => t.name, (t) => t.name);
  const selected = named.filter(({ piece }) => input.selector === undefined || piece.selector === input.selector);
  const relations = resolveRelations(tables, links).filter(({ from, to }) =>
    input.selector === undefined || from === input.selector || to === input.selector);
  const visible = selected.map(({ item }) => item.name);
  const connected = new Set(relations.flatMap(({ from, to }) => [from, to]));
  const nodes = new Set([...visible, ...connected]);
  const endpoint = (table: string, field: string) => field ? `${table} (${field})` : table;
  const relationships = rows(relations.map(({ from, to, field, target }) =>
    row(`${endpoint(from, field)} → ${endpoint(to, target)}`)).join(''), 'References');
  const fields = selected.map(({ item }) => group(item.name,
    rows(item.columns.map(({ name, type }) => row(name, type)).join(''), item.name),
  )).join('');
  return still(
    input,
    relationDrawing(
      [...nodes].map((name) => tables.find((t) => t.name === name) ?? { name, columns: [] }),
      relations,
    ) +
      (relationships ? group('References', relationships) : '') +
      fields,
    s.issue,
    named.map(({ piece }) => piece),
  );
}

export const sql = (input: PageInput) => database(input, 'sql');
export const prisma = (input: PageInput) => database(input, 'prisma');
export const dbml = (input: PageInput) => database(input, 'dbml');
