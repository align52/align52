import { asyncapi, openapi } from './apis.ts';
import { codeExtensions, diff, excerpt } from './code.ts';
import { dbml, prisma, sql } from './database.ts';
import { graphql, protobuf } from './outlines.ts';
import { jsonSchema, typescript } from './records.ts';
import { source, type PageInput, type Renderer } from './markup.ts';
import { Syntax } from './syntax.ts';

export type { PageInput, Piece, Renderer, Still } from './markup.ts';

interface Form {
  render: Renderer;
  /** Lowercase suffixes including the leading dot. Long suffixes are intentional. */
  extensions: readonly string[];
  /** A source signature for files without a form-specific extension. */
  content: (text: string, file: string) => boolean;
}

function topKey(text: string, key: string, extra?: (value: string) => boolean) {
  if (!/^\s*\{/.test(text)) return false;
  try {
    const value: unknown = JSON.parse(text);
    return value !== null && typeof value === 'object' && Object.hasOwn(value, key) &&
      (!extra || extra(String((value as Record<string, unknown>)[key])));
  } catch {
    // At an edit boundary, immediate JSON object keys still identify a form.
    const s = new Syntax(text);
    for (let i = 1; i < s.tokens.length; i = s.next(i)) {
      if (s.at(i) === JSON.stringify(key) && s.at(i + 1) === ':' &&
          (!extra || extra(s.at(i + 2).replace(/^"|"$/g, '')))) return true;
    }
    return false;
  }
}

const generic = (file: string) => /(?:^\.?[^.]+$|\.(?:txt|json|ya?ml)$)/i.test(file.split(/[\\/]/).at(-1) ?? file);
const isText = (file: string) => generic(file) && !/\.(?:json|ya?ml)$/i.test(file);
const yamlVersion = (text: string, key: string, major: string) =>
  new RegExp(`^["']?${key}["']?:[ \\t]*["']?[${major}]\\.`, 'm').test(text);

export const forms = {
  diff: { render: diff, extensions: ['.diff', '.patch'], content: (text, file) =>
    isText(file) && /^(?:diff --git |--- [^\r\n]+\r?\n\+\+\+ )/m.test(text) },
  openapi: { render: openapi, extensions: ['.openapi', '.openapi.json', '.openapi.yaml', '.openapi.yml'], content: (text, file) =>
    generic(file) && (topKey(text, 'openapi', (value) => /^3\./.test(value)) || yamlVersion(text, 'openapi', '3')) },
  asyncapi: { render: asyncapi, extensions: ['.asyncapi', '.asyncapi.json', '.asyncapi.yaml', '.asyncapi.yml'], content: (text, file) =>
    generic(file) && (topKey(text, 'asyncapi') || yamlVersion(text, 'asyncapi', '23')) },
  'json-schema': { render: jsonSchema, extensions: ['.schema.json', '.jsonschema'], content: (text, file) =>
    generic(file) && /^\s*\{/.test(text) &&
      (topKey(text, '$schema', (value) => /json-schema\.org/i.test(value)) ||
      topKey(text, '$defs') || topKey(text, 'properties') && topKey(text, 'type', (value) => value === 'object')) },
  typescript: { render: typescript, extensions: ['.d.ts', '.d.mts', '.d.cts'], content: (text, file) =>
    (/\.(?:ts|mts|cts)$/i.test(file) || isText(file)) &&
    /^\s*(?:(?:export|default|declare)\s+)*(?:interface\s+\w+[^{}]*\{|type\s+\w+[^=]*=)/m.test(text) },
  sql: { render: sql, extensions: ['.sql'], content: (text, file) =>
    isText(file) && /(?:^|;)\s*create\s+(?:(?:temp(?:orary)?|unlogged)\s+)?table\s/i.test(text) },
  prisma: { render: prisma, extensions: ['.prisma'], content: (text, file) =>
    isText(file) && /^\s*(?:model|datasource|generator)\s+\w+\s*\{/m.test(text) },
  dbml: { render: dbml, extensions: ['.dbml'], content: (text, file) =>
    isText(file) && /^\s*(?:Table\s+[^\r\n]+\{|Ref\s*[:{])/m.test(text) },
  graphql: { render: graphql, extensions: ['.graphql', '.gql', '.graphqls'], content: (text, file) =>
    isText(file) && /^\s*(?:type|input|schema|interface|enum|scalar)\s+(?:Query\b|Mutation\b|Subscription\b|\w+\s*\{[^}]*\w\s*:\s*\[?[A-Z]|\{\s*query\s*:)/m.test(text) },
  protobuf: { render: protobuf, extensions: ['.proto'], content: (text, file) =>
    isText(file) && /^\s*(?:(?:syntax|edition)\s*=\s*"(?:proto[23]|20\d\d)"|service\s+\w+\s*\{\s*rpc\s)/m.test(text) },
  code: { render: excerpt, extensions: codeExtensions.map((ext) => '.' + ext), content: (text, file) =>
    isText(file) && /^#![^\r\n]*(?:python|ruby|node|bash|zsh|fish|\/sh)\b/i.test(text) },
} satisfies Record<string, Form>;

export type FormName = keyof typeof forms;

const registry = Object.entries(forms) as [FormName, Form][];

export function detectForm(input: PageInput): FormName | undefined {
  const file = input.file.toLowerCase();
  const specific = registry.find(([name, form]) =>
    name !== 'code' && form.extensions.some((ext) => file.endsWith(ext)));
  if (specific) return specific[0];
  const text = source(input);
  const detected = registry.find(([, form]) => form.content(text, file));
  if (detected) return detected[0];
  return forms.code.extensions.some((ext) => file.endsWith(ext)) ? 'code' : undefined;
}
