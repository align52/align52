import { parse } from '@babel/parser';
import { entries, list, readDocument, record, shape, string } from './document.ts';
import { fold, group, row, rows, source, still, stopped, words, type Renderer } from './markup.ts';
import { Syntax } from './syntax.ts';

interface Field {
  name: string;
  type: string;
  fields?: Field[];
}

function fieldRows(fields: Field[], depth: number): string {
  return rows(fields.map((f) => {
    const children = f.fields?.length ? fieldRows(f.fields, depth + 1) : '';
    if (!children) return row(f.name, f.type);
    if (depth === 0) return row(f.name, f.type) + `<li class="forms-code-indent">${children}</li>`;
    return `<li class="forms-code-indent">${fold([f.name, f.type].filter(Boolean).join(' — '), children)}</li>`;
  }).join(''), 'Fields');
}

function schemaFields(value: unknown, depth = 0): Field[] {
  if (depth >= 32) return [];
  const schema = record(value);
  const fields: Field[] = [];
  const required = new Set(list(schema.required));
  for (const [name, raw] of entries(schema.properties)) {
    fields.push({
      name: required.has(name) ? name : `${name}?`,
      type: shape(raw),
      fields: schemaFields(raw, depth + 1),
    });
  }
  for (const key of ['allOf', 'oneOf', 'anyOf', 'prefixItems']) {
    list(schema[key]).forEach((raw, i) => fields.push({
      name: `${key} ${i + 1}`, type: shape(raw), fields: schemaFields(raw, depth + 1),
    }));
  }
  const item = record(schema.items);
  if (Object.keys(item).length) fields.push({ name: 'Items', type: shape(item), fields: schemaFields(item, depth + 1) });
  if (typeof schema.additionalProperties === 'object' && schema.additionalProperties) {
    fields.push({ name: 'Other properties', type: shape(schema.additionalProperties), fields: schemaFields(schema.additionalProperties, depth + 1) });
  }
  return fields;
}

export const schemaRows = (value: unknown) => fieldRows(schemaFields(value), 0);

export function apiSchemaRows(value: unknown) {
  function flatten(fields: Field[], prefix: string): string {
    return fields
      .map((f) => {
        const name = prefix + f.name;
        return row(name, f.type) + (f.fields?.length ? flatten(f.fields, name + '.') : '');
      })
      .join('');
  }
  return rows(flatten(schemaFields(value), ''), 'Fields');
}

export const jsonSchema: Renderer = (input) => {
  const text = source(input);
  const literal = text.trim();
  if (literal === 'true' || literal === 'false') return still(input, group('Schema', '', shape(literal === 'true')));
  const { root, issue } = readDocument(text, true);
  const definitions = entries({ ...record(root.definitions), ...record(root.$defs) })
    .map(([name, value]) => group(name, schemaRows(value), shape(value))).join('');
  const title = string(root.title) || 'Schema';
  const fields = schemaRows(root);
  return still(input, (Object.keys(root).length ?
    group(title, words(string(root.description)) + fields, shape(root)) : '') +
    (definitions ? group('Definitions', definitions) : ''), issue);
};

const parseTypes = (text: string) => parse(text, {
  sourceType: 'unambiguous',
  plugins: ['typescript'],
  errorRecovery: true,
});

type BabelStatement = ReturnType<typeof parseTypes>['program']['body'][number];
type Alias = Extract<BabelStatement, { type: 'TSTypeAliasDeclaration' }>;
type Interface = Extract<BabelStatement, { type: 'TSInterfaceDeclaration' }>;
type TypeNode = Alias['typeAnnotation'];
type Member = Interface['body']['body'][number];
type NodeRange = { start?: number | null; end?: number | null };
const spelling = (text: string, node?: NodeRange | null) =>
  node ? text.slice(node.start ?? 0, node.end ?? 0).trim().replace(/\s+/g, ' ') : '';

function typeLabel(text: string, node?: TypeNode, depth = 0): string {
  if (depth >= 32) return '…';
  if (node?.type === 'TSTypeLiteral') return 'object';
  if (node?.type === 'TSArrayType') return typeLabel(text, node.elementType, depth + 1) + '[]';
  return spelling(text, node);
}

function typeFields(text: string, node?: TypeNode, depth = 0): Field[] {
  if (depth >= 32 || !node) return [];
  switch (node.type) {
    case 'TSTypeLiteral': return members(text, node.members, depth + 1);
    case 'TSArrayType': return typeFields(text, node.elementType, depth + 1);
    case 'TSParenthesizedType': return typeFields(text, node.typeAnnotation, depth + 1);
    case 'TSIntersectionType':
    case 'TSUnionType':
      return node.types.flatMap((part) => {
        const fields = typeFields(text, part, depth + 1);
        return fields.length ? fields : [{ name: typeLabel(text, part), type: '' }];
      });
    default: return [];
  }
}

function members(text: string, nodes: Member[], depth = 0): Field[] {
  return nodes.map((node) => {
    if (node.type === 'TSPropertySignature' || node.type === 'TSMethodSignature') {
      const annotation = node.typeAnnotation?.typeAnnotation;
      const key = spelling(text, node.key);
      const params = node.type === 'TSMethodSignature'
        ? `(${node.parameters.map((p) => spelling(text, p)).join(', ')})` : '';
      const name = `${key}${node.optional ? '?' : ''}${params}`;
      return { name, type: typeLabel(text, annotation), fields: typeFields(text, annotation, depth) };
    }
    return { name: spelling(text, node), type: '' };
  });
}

// Babel maps complete declarations accurately. For a fatal edit, close the
// valid prefix at a few nearby token boundaries and preserve the first failure.
function recoverTypes(text: string, pos: number) {
  const syntax = new Syntax(text.slice(0, pos));
  const { tokens, ends } = syntax;
  const closes = new Map([['{', '}'], ['[', ']'], ['(', ')']]);
  const open: string[] = [];
  const candidates: { end: number; tail: string }[] = [];
  for (const [i, token] of tokens.entries()) {
    if (closes.has(token.text) && !ends.has(i)) open.unshift(closes.get(token.text)!);
    const next = tokens[i + 1];
    if ([':', '=', '.', '<', '=>', '|', '&'].includes(token.text) ||
        [':', '?'].includes(next?.text ?? text.slice(token.end, token.end + 1))) continue;
    if (next && token.text !== ';' && token.text !== ',' && next.line === token.line && i < tokens.length - 12) continue;
    const tail = open.join('');
    if (tail || !next || !ends.has(i)) candidates.push({ end: token.end, tail });
  }
  const boundaries = [ ...candidates.slice(-12), ...candidates.filter(({ tail }) => tail === '').slice(-3) ];
  const seen = new Set<number>();
  for (const { end, tail } of boundaries.sort((a, b) => b.end - a.end)) {
    if (seen.has(end)) continue;
    seen.add(end);
    try {
      return parseTypes(text.slice(0, end) + '\n' + tail).program.body;
    } catch { /* Try an earlier declaration or field boundary. */ }
  }
  return [];
}

export const typescript: Renderer = (input) => {
  const text = source(input);
  let declarations: BabelStatement[];
  let issue: string | undefined;
  try {
    const doc = parseTypes(text);
    declarations = doc.program.body;
    if (doc.errors?.length) issue = stopped(text, doc.errors[0]!.pos, 'Incomplete or invalid TypeScript.');
  } catch (error) {
    const pos = typeof error === 'object' && error && 'pos' in error && typeof error.pos === 'number' ? error.pos : text.length;
    issue = stopped(text, pos, 'Incomplete or invalid TypeScript.');
    declarations = recoverTypes(text, pos);
  }
  const body = declarations.map((raw) => {
    const node = raw.type === 'ExportNamedDeclaration' || raw.type === 'ExportDefaultDeclaration' ? raw.declaration : raw;
    if (node?.type === 'TSInterfaceDeclaration') {
      const bases = node.extends?.map((base) => spelling(text, base)).join(', ');
      return group(node.id.name + spelling(text, node.typeParameters), fieldRows(members(text, node.body.body), 0), bases ? `extends ${bases}` : '');
    }
    if (node?.type === 'TSTypeAliasDeclaration') {
      const name = node.id.name + spelling(text, node.typeParameters);
      const annotation = node.typeAnnotation;
      const label = annotation.type === 'TSUnionType' ? 'union' :
        annotation.type === 'TSIntersectionType' ? 'intersection' : typeLabel(text, annotation);
      return group(name, fieldRows(typeFields(text, annotation), 0), label);
    }
    if (node?.type === 'TSEnumDeclaration') {
      return group(node.id.name, rows(node.members.map((member) => row(spelling(text, member.id), spelling(text, member.initializer))).join(''), node.id.name), 'enum');
    }
    return '';
  }).join('');
  return still(input, body, issue);
};
