export default function(pi) {
  if (!process.env.ALIGN52_TOKEN) return;
  let continued = false;
  pi.on("before_agent_start", async () => {
    continued = false;
    await pages("pi", {event: "before_agent_start"});
  });
  if (watchShell) pi.on("tool_call", async (event, ctx) => {
    if (event.toolName === "bash") await pages("pi", {event:"tool_call", tool:event.toolName, call:event.toolCallId, input:event.input, cwd:ctx.cwd});
  });
  pi.on("tool_result", async (event, ctx) => {
    if (!event.isError) await pages("pi", {event: "tool_result", tool: event.toolName, call:event.toolCallId, input: event.input, cwd: ctx.cwd});
  });
  pi.on("agent_before_settle", async (event) => {
    if (continued) return;
    const {context} = await pages("pi", {event: "agent_before_settle", aborted: event.aborted});
    if (context) {
      continued = true;
      return {entries: [...event.entries, {type: "custom_message", customType: "align52-pages", content: context, display: false}], continue: true};
    }
  });
}
