import { isAlias, isMap, isScalar, isSeq, parseDocument } from 'yaml';
import { stopped } from './markup.ts';

export type RecordValue = Record<string, unknown>;
export const record = (value: unknown): RecordValue =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as RecordValue : {};
export const entries = (value: unknown) => Object.entries(record(value));
export const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
export const string = (value: unknown): string => typeof value === 'string' ? value : '';

export function localRef(root: unknown, value: unknown): RecordValue {
  const current = record(value);
  const ref = string(current.$ref);
  if (!ref.startsWith('#/')) return current;
  let target = root;
  for (const raw of ref.slice(2).split('/')) {
    const key = raw.replaceAll('~1', '/').replaceAll('~0', '~');
    const map = record(target);
    target = Object.hasOwn(map, key) ? map[key] : undefined;
  }
  return target ? { ...record(target), ...current } : current;
}

export function readDocument(text: string, json = false): { root: RecordValue; issue?: string } {
  let jsonIssue: string | undefined;
  if (json && text.trim()) {
    try {
      return { root: record(JSON.parse(text)) };
    } catch (error) {
      const match = /position (\d+)/.exec(String(error));
      jsonIssue = stopped(text, match ? Number(match[1]) : text.length, 'Incomplete or invalid JSON.');
    }
  }
  try {
    const doc = parseDocument(text, { prettyErrors: false, logLevel: 'silent' });
    const error = doc.errors[0];
    const issue = jsonIssue ?? (error && stopped(text, error.pos[0], 'Incomplete or invalid YAML.'));
    // Work from the partial syntax tree. Resolving an alias consumes the
    // same budget as copying its target and cannot revisit an ancestor.
    let remaining = text.length + 1;
    const active = new Set<object>();
    let aliasIssue: string | undefined;
    function read(node: unknown, depth = 0): unknown {
      if (node == null || depth >= 64 || remaining-- < 0) return undefined;
      if (isAlias(node)) {
        const target = node.resolve(doc);
        if (!target || active.has(target)) {
          aliasIssue ??= stopped(text, node.range?.[0] ?? 0, 'Unresolved or recursive YAML alias.');
          return undefined;
        }
        return read(target, depth + 1);
      }
      if (isScalar(node)) return node.value;
      if (!(isMap(node) || isSeq(node))) return undefined;
      active.add(node);
      const value = isMap(node) ? Object.fromEntries(node.items.flatMap(({ key, value }) =>
        isScalar(key) ? [[String(key.value), read(value, depth + 1)]] : [])) :
        node.items.map((item) => read(item, depth + 1));
      active.delete(node);
      return value;
    }
    const root = record(read(doc.contents));
    return { root, issue: issue ?? aliasIssue };
  } catch {
    return { root: {}, issue: jsonIssue ?? stopped(text, 0, 'Could not read the document.') };
  }
}

export function shape(value: unknown): string {
  if (typeof value === 'boolean') return value ? 'Any value' : 'No values';
  const schema = record(value);
  if (schema.$ref) return string(schema.$ref).split('/').at(-1) || 'Reference';
  if ('const' in schema) return JSON.stringify(schema.const) ?? '';
  if (Array.isArray(schema.enum)) return schema.enum.map((entry) => JSON.stringify(entry)).join(' | ');
  if (Array.isArray(schema.type)) return schema.type.map(string).join(' | ');
  if (schema.type === 'array' || schema.items) {
    // Limit this label to one array layer. The full structure is shown in its rows.
    const item = record(schema.items);
    const kind = string(item.$ref).split('/').at(-1) || string(item.type) || (item.properties ? 'object' : 'value');
    return `${kind}[]`;
  }
  const type = string(schema.type) || (schema.properties ? 'object' : '');
  const format = string(schema.format);
  return type && format ? `${type} (${format})` : type;
}
