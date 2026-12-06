import assert from 'node:assert/strict';
import test from 'node:test';
import { asInput, fixtures } from './gallery/fixtures.ts';
import { detectForm, forms, type FormName } from './index.ts';

const input = (file: string, text: string) => ({ file, bytes: new TextEncoder().encode(text) });
const draw = (form: FormName, file: string, text: string) => forms[form].render(input(file, text));
const match = (actual: string, pattern: RegExp) => assert.ok(pattern.test(actual), `Expected ${pattern} in ${actual}`);
const doesNotMatch = (actual: string, pattern: RegExp) => assert.ok(!pattern.test(actual), `Unexpected ${pattern} in ${actual}`);

test('the gallery renders every registered form with well-formed content', () => {
  for (const fixture of fixtures) {
    const { markup } = forms[fixture.form].render(asInput(fixture));
    match(markup, /<article class="forms-code">/);
    if (fixture.label === 'Incomplete protobuf') match(markup, /Parsing stopped at line 4/);
    else doesNotMatch(markup, /Parsing stopped/);
    assert.equal(detectForm(asInput(fixture)), fixture.form);
    assert.equal(forms[fixture.form].render(asInput(fixture)).markup, markup);
  }
  assert.deepEqual(new Set(fixtures.map((f) => f.form)), new Set(Object.keys(forms)));
});

test('selection respects form-specific suffixes, document headers, and code fallback', () => {
  assert.equal(detectForm(input('Set.D.MTS', 'broken')), 'typescript');
  assert.equal(detectForm(input('sets.ts', 'export interface Set { laps: number }')), 'typescript');
  assert.equal(detectForm(input('sets.ts', 'console.log("hi")')), 'code');
  assert.equal(detectForm(input('sets.json', '{"info":{"openapi":"3.1.0"}}')), 'code');
  assert.equal(detectForm(input('sets.json', '{"openapi":"3.0.0","paths":{')), 'openapi');
  assert.equal(detectForm(input('anything.yaml', 'asyncapi: 3.0.0')), 'asyncapi');
  assert.equal(detectForm(input('v2.yaml', 'openapi: 2.0.0')), 'code');
  assert.equal(detectForm(input('sets.json', '{"$schema":"https://json-schema.org/draft/2020-12/schema","type":"string"}')), 'json-schema');
  assert.equal(detectForm(input('script', '#!/usr/bin/env python')), 'code');
  assert.equal(detectForm(input('index.html', '<p>type Foo = string</p>')), undefined);
});

test('code renders escaped syntax and line numbers from an excerpt start', () => {
  const { markup } = forms.code.render({ ...input('unsafe<.py', 'def f():\n    return "<b> &" # note\n'), firstLine: 30 });
  match(markup, /unsafe&lt;\.py/);
  match(markup, /line-number">30<.*keyword">def</s);
  match(markup, /line-number">31<.*&lt;b&gt; &amp;.*comment"># note</s);
  doesNotMatch(markup, /<b>/);
});

test('unified diff tracks both file line numbers and preserves both syntax states', () => {
  const { markup } = draw('diff', 'train.patch',
    '--- a/a.js\n+++ b/a.js\n@@ -12,2 +12,2 @@\n-// old\n+const next = true;\n context\n--- a/b.py\n+++ /dev/null\n@@ -7 +0,0 @@\n-return None');
  match(markup, /a\.js.*hunk.*-12,2 \+12,2/s);
  match(markup, /removed"><span[^>]*><span>12<\/span><span><\/span>.*comment">\/\/ old/s);
  match(markup, /added"><span[^>]*><span><\/span><span>12<\/span>.*keyword">const/s);
  match(markup, /<span>13<\/span><span>13<\/span>/);
  match(markup, /b\.py.*keyword">return/s);
  doesNotMatch(markup, /Parsing stopped/);
  match(draw('diff', 'partial.diff', '@@ -1,2 +1,2 @@\n keep').markup,
    /Parsing stopped at line 3\. Incomplete hunk\./);
});

test('OpenAPI retains path parameters and references, with distinct readable operation pieces', () => {
  const doc = {
    openapi: '3.1.0',
    paths: {
      '/sets': {
        parameters: [{ $ref: '#/components/parameters/session' }],
        post: {
          summary: 'Save a set',
          requestBody: { content: { 'application/json': { schema: { $ref: '#/components/schemas/Set' } } } },
          responses: { '201': { description: 'Saved' } },
        },
        get: { summary: 'List sets', responses: { '200': { description: 'Sets' } } },
      },
      '/sets/': { post: { summary: 'Different route' } },
    },
    components: { parameters: { session: { name: 'session', in: 'query', schema: { type: 'string' } } } },
  };
  const page = input('sets.json', JSON.stringify(doc));
  const all = forms.openapi.render(page);
  assert.deepEqual(all.pieces, [
    { name: 'post-sets', selector: 'post /sets' },
    { name: 'get-sets', selector: 'get /sets' },
    { name: 'post-sets-2', selector: 'post /sets/' },
  ]);
  const selected = forms.openapi.render({ ...page, selector: 'post /sets' }).markup;
  match(selected, /Save a set.*session \(query\).*Request body.*application\/json.*Set.*201.*Saved/s);
  doesNotMatch(selected, /List sets|Different route/);
  const partial = draw('openapi', 'sets.json', '{"openapi":"3.0.0","paths":{"/sets":{"post":{"summary":"Save a set"}},"/broken":');
  match(partial.markup, /Save a set.*Parsing stopped at line 1/s);
  assert.equal(partial.pieces.length, 1);
});

test('JSON Schema and TypeScript show one layer of nesting and fold the next', () => {
  const schema = fixtures.find((f) => f.form === 'json-schema')!;
  const types = fixtures.find((f) => f.form === 'typescript')!;
  for (const [fixture, field, deeper] of [[schema, 'length', 'venue'], [types, 'perHundred', 'source']] as const) {
    const { markup } = forms[fixture.form].render(asInput(fixture));
    match(markup, new RegExp(`kit-row-label"[^>]*>${field}</span>`));
    match(markup, new RegExp(`<details class="forms-code-fold"><summary[^>]*>${deeper}`));
  }
  match(draw('typescript', 'file.d.ts', 'interface Ride { good: number; broken:').markup,
    /good.*number.*Parsing stopped at line 1/s);
  match(draw('json-schema', 'file.schema.json', '{"properties":{"good":{"type":"number"},"broken":').markup,
    /good.*number.*Parsing stopped at line 1/s);
});

test('SQL draws inline and composite references, including quoted names and ALTER TABLE', () => {
  const text = `CREATE TABLE public."Swim sessions" (id BIGINT, lane DECIMAL(8, 3));
CREATE TABLE sets (id INT, session_id BIGINT REFERENCES public."Swim sessions"(id),
  lane NUMERIC(8, 3), CONSTRAINT verify FOREIGN KEY (session_id, lane) REFERENCES public."Swim sessions"(id, lane));
ALTER TABLE sets ADD CONSTRAINT loop FOREIGN KEY (id) REFERENCES sets(id);
CREATE TABLE incomplete (keep INT, bad`;
  const page = input('fixture.sql', text);
  const all = forms.sql.render(page);
  assert.deepEqual(all.pieces.map((p) => p.name), ['public-swim-sessions', 'sets', 'incomplete']);
  match(all.markup, /<svg.*<path d="M/s);
  match(all.markup, /NUMERIC\(8, 3\)/);
  match(all.markup, /sets \(session_id, lane\).*public\.Swim sessions \(id, lane\)/s);
  match(all.markup, /sets \(id\).*sets \(id\).*keep.*Parsing stopped/s);
  const detail = forms.sql.render({ ...page, selector: 'sets' }).markup;
  doesNotMatch(detail, />incomplete<|>keep</);
  match(detail, /session_id/);
});

test('Prisma and DBML retain table relationships through partial edits', () => {
  const prisma = draw('prisma', 'data.prisma', `model Pool {
 id Int @id
 sessions Session[]
}
model Session {
 id Int @id
 poolId Int
 pool Pool @relation(fields: [poolId], references: [id])
 bad`);
  assert.deepEqual(prisma.pieces.map((p) => p.name), ['pool', 'session']);
  match(prisma.markup, /Session \(poolId\).*Pool \(id\).*poolId.*Parsing stopped/s);
  const dbml = draw('dbml', 'data.dbml', `Table public.pools as p {
 id int
}
Table sets {
 pool_id int [ref: > p.id]
 kind varchar(25)
}
Ref other: p.id < sets.pool_id
Table sample {
 ok numeric(4, 2)
 unfinished`);
  assert.deepEqual(dbml.pieces.map((p) => p.name), ['public-pools', 'sets', 'sample']);
  match(dbml.markup, /sets \(pool_id\).*public\.pools \(id\).*varchar\(25\).*numeric\(4, 2\).*Parsing stopped/s);
});

test('GraphQL, Protobuf and AsyncAPI present valid declarations from incomplete source', () => {
  const gql = draw('graphql', 'pools.graphql',
    'type Query { set(id: ID!): Set! sets: [Set!]! } enum Stroke { FREE BACK } type Set { laps: Int! bad:');
  match(gql.markup, /set\(id: ID!\).*\[Set!\]!.*FREE.*BACK.*laps.*Parsing stopped/s);
  const proto = draw('protobuf', 'watch.proto',
    'package pool; message Lap { repeated float time = 1; } service Watch { rpc LapTimes (stream Lap) returns (Lap); rpc broken (');
  match(proto.markup, /repeated float.*Watch.*gRPC service.*LapTimes.*Request.*stream Lap.*Response.*Lap.*Parsing stopped/s);
  const asyncapi = draw('asyncapi', 'watch.yaml',
    'asyncapi: 3.0.0\nchannels:\n  watch:\n    address: watch.lap\noperations:\n  ingest:\n    action: receive\n    channel: {$ref: "#/channels/watch"}\n  broken: [');
  match(asyncapi.markup, /Channels.*watch\.lap.*Operations.*receive.*ingest.*watch\.lap.*Parsing stopped/s);
});

test('generated markup does not interpret source strings as elements or attributes', () => {
  const file = 'abc"><script>alert()</script>';
  const content = '{"paths":{"/<button>":{"post":{"summary":"</p><img src=x onerror=alert()>"}}}}';
  const page = draw('openapi', file, content);
  doesNotMatch(page.markup, /<(?:script|img|button)(?:[\s>])/);
  match(page.markup, /&lt;img src=x onerror=alert\(\)&gt;/);
  match(page.markup, /title="abc&quot;&gt;&lt;script&gt;/);
});

test('the ten-table drawing puts reference fields beside their links and targets to the right', () => {
  const tables = Array.from({length:10},(_,i)=>
    'CREATE TABLE stage_'+i+' (n int PRIMARY KEY'+(i ? ', prior int REFERENCES stage_'+(i-1)+'(n)' : '')+');');
  const {markup}=draw('sql','stages.sql',tables.join('\n'));
  const nodes=[...markup.matchAll(/<g class="forms-code-entity"><rect x="(\d+)"[^>]*><\/rect>(.*?)<\/g>/gs)];
  assert.equal(nodes.length,10);
  for(const [i,node] of nodes.entries()){
    match(node[2]!,/PK +n/);
    if(i>0){match(node[2]!,/FK +prior/);assert.ok(Number(node[1])<Number(nodes[i-1]![1]));}
  }
});

test('SQL primary keys added after their table reach the drawing', () => {
  const { markup } = draw('sql', 'meet.sql',
    'CREATE TABLE meet (id int); ALTER TABLE meet ADD CONSTRAINT meet_pk PRIMARY KEY (id);');
  match(markup, /PK +id/);
});
