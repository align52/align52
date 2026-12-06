import { group, row, rows, source, still, type Renderer } from './markup.ts';
import { identifier, Syntax, unquote } from './syntax.ts';

const gqlKinds = new Set(['type', 'input', 'enum', 'interface', 'scalar', 'union', 'schema', 'directive']);

function skipDirectives(s: Syntax, start: number, end: number) {
  let i = start;
  while (s.at(i) === '@' && i < end) {
    i += 2;
    if (s.at(i) === '(') i = s.next(i, end);
  }
  return i;
}

function gqlMembers(s: Syntax, at: number, end: number, kind: string): string {
  const members: string[] = [];
  let i = at;
  while (i < end) {
    if (s.at(i).startsWith('"') || s.at(i) === ',') { i++; continue; }
    const name = s.at(i++);
    if (!identifier(name)) { s.stop(i - 1, 'Expected a GraphQL field.'); break; }
    if (kind === 'enum') {
      members.push(row(name));
      i = skipDirectives(s, i, end);
      continue;
    }
    const afterArgs = s.at(i) === '(' ? s.next(i, end) : i;
    const label = name + s.raw(i, afterArgs);
    i = afterArgs;
    if (s.at(i) !== ':') { s.stop(i, 'Expected a field type.'); break; }
    const first = ++i;
    if (s.at(i) === '[') i = s.next(i, end);
    else if (identifier(s.at(i))) i++;
    if (s.at(i) === '!') i++;
    if (i === first || i > end) { s.stop(i, 'Expected a field type.'); break; }
    const type = s.raw(first, i);
    if (s.at(i) === '=') {
      const value = s.at(i + 1);
      const negative = value === '-' ? 1 : 0;
      if (i + 1 + negative >= end) { s.stop(end, 'Expected a default value.'); break; }
      i = s.next(i + 1 + negative, end);
    }
    members.push(row(label, type));
    i = skipDirectives(s, i, end);
  }
  return members.join('');
}

export const graphql: Renderer = (input) => {
  const s = new Syntax(source(input), 'hash');
  const end = s.tokens.length;
  const declarations = [];
  for (let i = 0; i < end;) {
    if (s.at(i).startsWith('"') || s.at(i) === ',') { i++; continue; }
    const extended = s.at(i) === 'extend';
    if (extended) i++;
    const kind = s.at(i++);
    if (!gqlKinds.has(kind)) { s.stop(i - 1, 'Expected a GraphQL declaration.'); break; }
    const first = i;
    const name = kind === 'schema' ? 'Schema' : kind === 'directive' ? '@' + s.at(++i) : s.at(i);
    if (kind !== 'schema' && !identifier(kind === 'directive' ? name.slice(1) : name)) {
      s.stop(i, 'Expected a declaration name.');
      break;
    }
    if (kind !== 'schema') i++;
    const isBlock = ['type', 'input', 'enum', 'interface', 'schema'].includes(kind);
    // The next declaration kind can also be the name of a directive or interface.
    // Skip those header structures before looking for a declaration boundary.
    const note = extended ? `extend ${kind}` : kind;
    if (s.at(i) === 'implements') {
      i++;
      if (s.at(i) === '&') i++;
      if (identifier(s.at(i))) i++;
      while (s.at(i) === '&' && identifier(s.at(i + 1))) i += 2;
    }
    i = skipDirectives(s, i, end);
    if (isBlock) {
      if (s.at(i) === '{') {
        const close = s.end(i);
        const members = gqlMembers(s, i + 1, close, kind);
        declarations.push(group(name, rows(members, name), note));
        i = close + 1;
      } else {
        declarations.push(group(name, '', note));
      }
    } else {
      if (kind === 'union' && s.at(i) === '=') {
        i++;
        if (s.at(i) === '|') i++;
        if (identifier(s.at(i))) i++;
        while (s.at(i) === '|' && identifier(s.at(i + 1))) i += 2;
      }
      if (kind === 'directive') {
        if (s.at(i) === '(') i = s.next(i);
        if (s.at(i) === 'repeatable') i++;
        if (s.at(i) === 'on') {
          i++;
          if (s.at(i) === '|') i++;
          if (identifier(s.at(i))) i++;
          while (s.at(i) === '|' && identifier(s.at(i + 1))) i += 2;
        }
      }
      const signatureStart = kind === 'directive' ? first + 2 : first + 1;
      const signature = s.raw(signatureStart, i);
      declarations.push(group(name, signature ? rows(row(signature), name) : '', note));
    }
  }
  return still(input, declarations.join(''), s.issue);
};

const protoKinds = new Set(['message', 'enum', 'service', 'oneof', 'extend']);
const protoMeta = new Set(['syntax', 'edition', 'package', 'import', 'option', 'reserved', 'extensions']);

function protoBlock(s: Syntax, start: number, end: number, kind: string, depth = 0): string {
  const members = [];
  const nested = [];
  for (let i = start; i < end;) {
    const key = s.at(i);
    if (key === ';') { i++; continue; }
    if (protoKinds.has(key)) {
      const open = s.find(i + 1, end, ['{', ';', '}']);
      const name = s.raw(i + 1, open);
      if (!name || s.at(open) !== '{') { s.stop(open, `Expected a ${key} body.`); break; }
      const close = s.end(open, end);
      const body = depth < 32 ? protoBlock(s, open + 1, close, key, depth + 1) : '';
      nested.push(group(name, body, key === 'service' ? 'gRPC service' : key));
      i = close + 1;
      continue;
    }
    if (key === 'rpc' && kind === 'service') {
      const name = s.at(i + 1);
      const request = i + 2;
      const returns = s.next(request, end);
      const response = returns + 1;
      if (!identifier(name) || s.at(request) !== '(' || !s.ends.has(request) ||
          s.at(returns) !== 'returns' || s.at(response) !== '(' || !s.ends.has(response)) {
        s.stop(Math.min(returns, end), 'Expected an RPC request and response type.');
        break;
      }
      const next = s.next(response, end);
      nested.push(group(name, rows(
        row('Request', s.raw(request + 1, returns - 1)) + row('Response', s.raw(response + 1, next - 1)), name),
      'RPC'));
      if (s.at(next) !== '{' && s.at(next) !== ';') s.stop(next, 'Expected ; or an RPC options block.');
      i = s.at(next) === '{' ? s.next(next, end) : next;
      continue;
    }
    const semi = s.find(i, end, [';']);
    const equals = s.find(i, semi, ['=']);
    if (protoMeta.has(key)) {
      if (key === 'package' || key === 'import') members.push(row(unquote(s.raw(i + 1, semi)), '', key));
    } else if (equals > i && equals + 1 < semi && identifier(s.at(equals - 1)) && /^-?\d/.test(s.raw(equals + 1, Math.min(semi, equals + 3)))) {
      const label = s.at(equals - 1);
      const number = s.at(equals + 1) === '-' ? '-' + s.at(equals + 2) : s.at(equals + 1);
      members.push(row(label, s.raw(i, equals - 1) || number, kind === 'enum' ? '' : number));
    } else {
      s.stop(Math.min(equals + 1, semi), 'Expected a declaration or numbered field.');
    }
    if (semi === end) s.stop(end, 'Expected ;.');
    i = semi + 1;
  }
  return rows(members.join(''), 'Declarations') + nested.join('');
}

export const protobuf: Renderer = (input) => {
  const s = new Syntax(source(input));
  return still(input, protoBlock(s, 0, s.tokens.length, ''), s.issue);
};
