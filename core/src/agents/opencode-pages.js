export default {
  id: "align52-pages",
  async setup(ctx) {
    if (!process.env.ALIGN52_TOKEN) return;
    const controller = new AbortController();
    const types = ["session.execution.succeeded", "session.execution.interrupted", "session.execution.failed"];
    let root;
    let active = false;
    let continuation = false;

    // Await the first primary request before any of its tools can modify files.
    const before = await ctx.session.hook("model.request", async event => {
      if (event.kind !== "primary" || continuation || active) return;
      if (!root) {
        const session = await ctx.session.get({sessionID: event.sessionID});
        if (!session || session.parentID) return;
        root = event.sessionID;
      }
      if (root !== event.sessionID) return;
      await pages("opencode", {type: "session.execution.started"});
      active = true;
    });
    const shell = watchShell && await ctx.tool.hook("execute.before", async event => {
      if (active && event.sessionID === root && ["shell","bash"].includes(event.tool))
        await pages("opencode", {type:"tool.started", tool:event.tool, call:event.callID, input:event.input, cwd:ctx.location.directory});
    });
    const after = await ctx.tool.hook("execute.after", async event => {
      if (active && event.status === "completed" && event.sessionID === root)
        await pages("opencode", {type: "tool.completed", tool: event.tool, call:event.callID, input: event.input, cwd: ctx.location.directory});
    });
    const stream = ctx.event.subscribe({types, signal: controller.signal});
    void (async () => {
      try {
        for await (const {type, data} of stream) {
          if (!root || data?.sessionID !== root) continue;
          if (continuation) { continuation = false; continue; }
          if (!active) continue;
          active = false;
          const {context} = await pages("opencode", {type});
          if (context) {
            continuation = true;
            try { await ctx.session.prompt({sessionID: root, text: context}); }
            catch { continuation = false; }
          }
        }
      } catch (error) {
        if (!controller.signal.aborted) console.error("Align52 page events:", error.message);
      }
    })();
    return async () => {
      controller.abort();
      await before.dispose();
      await after.dispose();
      if (shell) await shell.dispose();
    };
  },
};
