import { entries, list, localRef, readDocument, record, shape, string } from './document.ts';
import { apiSchemaRows, schemaRows } from './records.ts';
import { group, heading, namePieces, row, rows, source, still, words, type Renderer } from './markup.ts';

const methods = new Set(['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace']);

function mediaGroups(root: unknown, value: unknown) {
  return entries(value).map(([name, media]) => {
    const schema = record(media).schema;
    return heading(name, shape(schema)) + apiSchemaRows(localRef(root, schema));
  }).join('');
}

function parameters(root: unknown, inherited: unknown, own: unknown) {
  const values = new Map<string, ReturnType<typeof record>>();
  for (const raw of [...list(inherited), ...list(own)]) {
    const param = localRef(root, raw);
    values.set(JSON.stringify([param.in, param.name, param.$ref && !param.name ? param.$ref : null]), param);
  }
  return [...values.values()].map((p) => {
    const name = string(p.name) || string(p.$ref);
    if (!name) return '';
    const type = shape(p.schema);
    const description = string(p.description);
    const label = string(p.in) ? `${name} (${string(p.in)})` : name;
    return row(p.required === true ? `${label} *` : label, type) + (description ? row(description) : '');
  }).join('');
}

const jsonInput = (file: string, text: string) => /\.json$/i.test(file) ||
  !/\.ya?ml$/i.test(file) && /^\s*[\[{]/.test(text);

export const openapi: Renderer = (input) => {
  const text = source(input);
  const { root, issue } = readDocument(text, jsonInput(input.file, text));
  const operations = entries(root.paths).flatMap(([path, value]) => {
    const pathItem = localRef(root, value);
    return entries(pathItem).filter(([method, op]) => methods.has(method) && op && typeof op === 'object')
      .map(([method, op]) => ({ path, method, op: record(op), inherited: pathItem.parameters }));
  });
  const named = namePieces(operations, ({ method, path }) => `${method} ${path}`, ({ method, path }) => `${method} ${path}`);
  const endpoints: string[] = [];
  for (const { piece, item } of named) {
    if (input.selector !== undefined && piece.selector !== input.selector) continue;
    const { path, method, op, inherited } = item;
    const params = rows(parameters(root, inherited, op.parameters), 'Parameters');
    const request = localRef(root, op.requestBody);
    const body = op.requestBody ? group('Request body',
      words(string(request.description)) + mediaGroups(root, request.content) +
      words(!request.content && !request.description ? string(request.$ref) : ''),
      request.required === true ? 'Required' : '') : '';
    const responses = entries(op.responses).map(([status, value]) => {
      const response = localRef(root, value);
      const caption = string(response.description) || string(response.$ref);
      const media = mediaGroups(root, response.content);
      return heading(status, caption) + media;
    }).join('');
    const summary = string(op.summary) || string(op.description);
    endpoints.push(
      group(
        method.toUpperCase() + ' ' + path,
        words(summary) +
          (params ? heading('Parameters') + params : '') +
          body +
          (responses ? group('Responses', responses) : ''),
      ),
    );
  }
  const info = record(root.info);
  const title = string(info.title);
  const content =
    (title && input.selector === undefined ? heading(title, string(info.version)) : '') + endpoints.join('');
  return still(input, content, issue, named.map(({ piece }) => piece));
};

export const asyncapi: Renderer = (input) => {
  const text = source(input);
  const { root, issue } = readDocument(text, jsonInput(input.file, text));
  const info = record(root.info);
  const title = string(info.title);
  const servers = entries(root.servers).map(([key, raw]) => {
    const server = localRef(root, raw);
    const address = string(server.host) || string(server.url) || string(server.$ref);
    return row(key, address, string(server.protocol));
  }).join('');
  const channels = entries(root.channels).map(([key, raw]) => {
    const channel = localRef(root, raw);
    const address = string(channel.address) || key;
    const legacy = ['publish', 'subscribe'].flatMap((action) => {
      if (!channel[action]) return [];
      const op = localRef(root, channel[action]);
      const message = localRef(root, op.message);
      return [row(string(op.operationId) || string(op.summary) || action, string(message.name) || string(message.$ref), action)];
    });
    const messages = entries(channel.messages).map(([name, rawMessage]) => row(name, shape(localRef(root, rawMessage).payload)));
    return group(address, rows([...legacy, ...messages].join(''), address));
  }).join('');
  const operations = entries(root.operations).map(([name, raw]) => {
    const op = localRef(root, raw);
    const channel = localRef(root, op.channel);
    return row(name, string(channel.address) || string(channel.$ref), string(op.action));
  }).join('');
  const components = record(root.components);
  const types = entries(components.schemas).map(([name, raw]) => group(name, schemaRows(raw), shape(raw))).join('');
  const messages = entries(components.messages).map(([name, raw]) => {
    const message = localRef(root, raw);
    return row(name, shape(message.payload) || string(message.contentType));
  }).join('');
  return still(input,
    (title ? heading(title, string(info.version)) : '') +
    (servers ? group('Servers', rows(servers, 'Servers')) : '') +
    (channels ? group('Channels', channels) : '') +
    (operations ? group('Operations', rows(operations, 'Operations')) : '') +
    (messages ? group('Messages', rows(messages, 'Messages')) : '') +
    (types ? group('Types', types) : ''), issue);
};
