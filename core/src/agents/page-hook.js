// The generated project plugin is inert outside an Align52 terminal.
import { spawn } from "node:child_process";

function pages(agent, payload) {
  if (!process.env.ALIGN52_TOKEN || !process.env.ALIGN52_PAGES_EXE) return Promise.resolve({});
  return new Promise(resolve => {
    const child = spawn(process.env.ALIGN52_PAGES_EXE, ["hook", agent, "pages"], {stdio: ["pipe", "pipe", "ignore"]});
    let text = "";
    child.stdout.on("data", chunk => { text += chunk; });
    child.on("error", () => resolve({}));
    child.on("close", () => { try { resolve(JSON.parse(text)); } catch { resolve({}); } });
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify(payload));
  });
}
