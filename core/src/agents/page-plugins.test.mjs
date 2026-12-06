import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PassThrough } from "node:stream";

async function plugin(name) {
  const script = await readFile(new URL(name + "-pages.js", import.meta.url), "utf8");
  const source = `const process={env:{ALIGN52_TOKEN:"fixture"}};
    const watchShell = true;
    const pages = (...args) => globalThis.fixturePages(...args);
    ${script}`;
  return (await import("data:text/javascript," + encodeURIComponent(source))).default;
}
test("Pi preserves proposed entries and continues once before settling", async () => {
  const calls = [];
  globalThis.fixturePages = async (_, data) => {
    calls.push(data);
    return {context: "Renew clock."};
  };
  const handlers = {};
  (await plugin("pi"))({on(name, handler) { handlers[name] = handler; }});
  await handlers.before_agent_start();
  await handlers.tool_result({toolName: "edit", input: {path: String.raw`src\main.rs`}}, {cwd: String.raw`C:\work tree`});
  const event = {entries: [{type: "fixture"}]};
  const result = await handlers.agent_before_settle(event);
  assert.deepEqual(result.entries[0], event.entries[0]);
  assert.equal(result.entries[1].content, "Renew clock.");
  assert.equal(result.continue, true);
  assert.equal(await handlers.agent_before_settle(event), undefined);
  assert.equal(calls[1].cwd, String.raw`C:\work tree`);
  assert.equal(calls[1].input.path, String.raw`src\main.rs`);
  assert.deepEqual(calls.map(call => call.event), ["before_agent_start", "tool_result", "agent_before_settle"]);
});
test("OpenCode sends one prompt to the root and ignores its continuation", async () => {
  const calls = [];
  globalThis.fixturePages = async (_, data) => {
    calls.push(data.type);
    return {context: "Renew clock."};
  };
  const events = new PassThrough({objectMode: true});
  const handlers = {};
  const hook = async (name, callback) => {
    handlers[name] = callback;
    return {dispose() { delete handlers[name]; }};
  };
  const prompts = [];
  const delivered = Promise.withResolvers();
  const stopped = await (await plugin("opencode")).setup({
    session: {hook, async get({sessionID}) { return {parentID: sessionID === "child" ? "root" : null}; },
      async prompt(input) { prompts.push(input); delivered.resolve(); }},
    tool: {hook}, location: {directory: "/fixture"},
    event: {subscribe() { return events; }},
  });
  const request = sessionID => handlers["model.request"]({sessionID, kind: "primary"});
  await request("child");
  await request("root");
  await handlers["execute.after"]({sessionID: "root", status: "completed", tool: "edit", input: {path:"main.rs"}});
  const end = {type: "session.execution.succeeded", data: {sessionID: "root"}};
  events.write(end);
  await delivered.promise;
  await request("root");
  events.end(end);
  await new Promise(resolve => events.on("end", resolve));
  await stopped();
  assert.deepEqual(calls, ["session.execution.started", "tool.completed", "session.execution.succeeded"]);
  assert.deepEqual(prompts, [{sessionID: "root", text: "Renew clock."}]);
  assert.deepEqual(handlers, {});
});
