// Align52's part in OpenCode's terminal interface. Align52 writes this file
// before each run and names its folder in OPENCODE_CLI_CONFIG_CONTENT, for
// that run alone; a change made here is overwritten.
//
// It tells Align52 what the session on screen does: each event that counts is
// given to `align52 hook opencode` on standard input, as OpenCode's server
// sent it, with what the event leaves out (the tool's name, the last text
// said). Align52 only notices approvals and questions; the person answers in
// OpenCode's own dialog.
import { spawn } from "node:child_process";

const ALIGN52 = "@ALIGN52@";

const HEARD = new Set([
  "session.inbox.enqueued",
  "session.execution.started",
  "session.step.ended",
  "session.execution.succeeded",
  "session.execution.failed",
  "session.execution.interrupted",
  "session.tool.called",
  "permission.asked",
  "permission.replied",
  "form.created",
  "form.replied",
  "form.cancelled",
]);

// Runs the hook with one payload and waits for it to finish.
function hook(payload) {
  return new Promise((resolve) => {
    try {
      const child = spawn(ALIGN52, ["hook", "opencode"], { stdio: ["pipe", "ignore", "ignore"] });
      child.on("error", () => resolve());
      child.on("close", () => resolve());
      child.stdin.on("error", () => {});
      child.stdin.end(JSON.stringify(payload));
    } catch {
      resolve();
    }
  });
}

export default {
  id: "align52",
  setup(context) {
    const tools = new Map(); // a tool call's name, by the call's id
    const texts = new Map(); // what a session last said in its turn
    // The session this run is: the one on screen, or the one whose
    // sub-agent is on screen. A sub-agent is a session of its own, and what
    // it does is not reported.
    const shown = () => {
      const route = context.ui.router.current();
      if (route?.type !== "session") return undefined;
      return context.data.session.root(route.sessionID) ?? route.sessionID;
    };
    // One hook after the other, so that the events arrive in their order.
    let last = hook({ type: "ready" });
    return context.data.listen(({ details }) => {
      try {
        const { id, type, data } = details ?? {};
        const session = data?.sessionID ?? data?.form?.sessionID;
        if (!type || !session || session !== shown()) return;
        if (type === "session.tool.input.started") tools.set(data.id, data.name);
        if (type === "session.text.ended") texts.set(session, data.text);
        if (type === "session.execution.started") texts.delete(session);
        // What a person told it; what a sub-agent brings back is no prompt.
        if (type === "session.inbox.enqueued" && data.item?.type !== "user") return;
        if (!HEARD.has(type)) return;
        const payload = type === "session.step.ended" ? { id, type, data: { tokens: data.tokens } } : { id, type, data };
        if (type === "session.tool.called") {
          payload.tool = tools.get(data.id);
          tools.delete(data.id);
        }
        if (type === "session.execution.succeeded") payload.text = texts.get(session);
        last = last.then(() => hook(payload));
      } catch {}
    });
  },
};
