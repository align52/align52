// OpenCode's server owns permission decisions and model requests. Install this part
// on the run's standalone server so a shared server never gets a terminal's token.
import { spawn } from "node:child_process";

const ALIGN52 = "@ALIGN52@";
function answer(payload) {
  return new Promise(resolve => {
    const child = spawn(ALIGN52, ["hook", "opencode"], { stdio: ["pipe", "pipe", "ignore"] });
    let text = "";
    child.stdout.on("data", chunk => { text += chunk; });
    child.on("error", () => resolve({}));
    child.on("close", () => { try { resolve(JSON.parse(text)); } catch { resolve({}); } });
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify(payload));
  });
}

export default {
  id: "align52-board",
  async setup(ctx) {
    await ctx.session.hook("context", async event => {
      if (process.env.ALIGN52_START_INSTRUCTIONS) {
        event.system.push({ type: "text", text: process.env.ALIGN52_START_INSTRUCTIONS });
      }
      const reply = await answer({ type: "board.context" });
      if (reply.context) event.system.push({ type: "text", text: reply.context });
    });
  },
};
