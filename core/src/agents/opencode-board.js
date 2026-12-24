// OpenCode's server owns permission decisions, model requests, and session-scoped
// page-turn reminders. Install this part on the run's standalone server so a shared
// server never gets a terminal's token and no project plugin file is written.
import { spawn } from "node:child_process";

const ALIGN52 = "@ALIGN52@";
function runHook(exe, args, payload) {
  return new Promise(resolve => {
    const child = spawn(exe, args, { stdio: ["pipe", "pipe", "ignore"] });
    let text = "";
    child.stdout.on("data", chunk => { text += chunk; });
    child.on("error", () => resolve({}));
    child.on("close", () => { try { resolve(JSON.parse(text)); } catch { resolve({}); } });
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify(payload));
  });
}

function answer(payload) {
  return runHook(ALIGN52, ["hook", "opencode"], payload);
}

function pages(payload) {
  const exe = process.env.ALIGN52_RUN_PAGES_EXE || ALIGN52;
  return runHook(exe, ["hook", "opencode", "pages"], payload);
}

export default {
  id: "align52-board",
  async setup(ctx) {
    const disposers = [];
    let sentStart = false;
    let pendingBeginContext = null;
    const contextHook = await ctx.session.hook("context", async event => {
      if (!sentStart) {
        sentStart = true;
        if (process.env.ALIGN52_START_INSTRUCTIONS) {
          event.system.push({ type: "text", text: process.env.ALIGN52_START_INSTRUCTIONS });
        }
        const reply = await answer({ type: "board.context" });
        if (reply.context) event.system.push({ type: "text", text: reply.context });
      }
      if (pendingBeginContext) {
        const text = pendingBeginContext;
        pendingBeginContext = null;
        event.system.push({ type: "text", text });
      }
    });
    if (contextHook?.dispose) disposers.push(() => contextHook.dispose());

    // Session-scoped Remind & anchor tracking (Finding 18, no project plugin file).
    if (process.env.ALIGN52_TOKEN && ctx.tool && ctx.event) {
      const controller = new AbortController();
      const types = ["session.execution.succeeded", "session.execution.interrupted", "session.execution.failed"];
      let root;
      let active = false;
      let continuation = false;

      const before = await ctx.session.hook("model.request", async event => {
        if (event.kind !== "primary" || continuation || active) return;
        if (!root) {
          const session = await ctx.session.get({ sessionID: event.sessionID });
          if (!session || session.parentID) return;
          root = event.sessionID;
        }
        if (root !== event.sessionID) return;
        const pageReply = await pages({ type: "session.execution.started" });
        if (pageReply.context) pendingBeginContext = pageReply.context;
        active = true;
      });
      if (before?.dispose) disposers.push(() => before.dispose());

      const shell = await ctx.tool.hook("execute.before", async event => {
        if (active && event.sessionID === root && ["shell", "bash"].includes(event.tool)) {
          await pages({ type: "tool.started", tool: event.tool, call: event.callID, input: event.input, cwd: ctx.location?.directory });
        }
      });
      if (shell?.dispose) disposers.push(() => shell.dispose());

      const after = await ctx.tool.hook("execute.after", async event => {
        if (active && event.status === "completed" && event.sessionID === root) {
          await pages({ type: "tool.completed", tool: event.tool, call: event.callID, input: event.input, cwd: ctx.location?.directory });
        }
      });
      if (after?.dispose) disposers.push(() => after.dispose());

      const stream = ctx.event.subscribe({ types, signal: controller.signal });
      void (async () => {
        try {
          for await (const { type, data } of stream) {
            if (!root || data?.sessionID !== root) continue;
            if (continuation) { continuation = false; continue; }
            if (!active) continue;
            active = false;
            const { context } = await pages({ type });
            if (context) {
              continuation = true;
              try { await ctx.session.prompt({ sessionID: root, text: context }); }
              catch { continuation = false; }
            }
          }
        } catch (error) {
          if (!controller.signal.aborted) console.error("Align52 page events:", error.message);
        }
      })();
      disposers.push(() => controller.abort());
    }

    return async () => {
      for (const dispose of disposers) await dispose();
    };
  },
};
