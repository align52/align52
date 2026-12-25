//! Model-facing hook replies are separate from terminal status and permission prompts.
use align52_proto::{PageHook, PageHookAnswer};
use serde_json::{Value, json};

// The existing PageShellEnd wire shape carries just a call ID. Reserve
// a leading NUL (not an agent ID) for "close without searching". Older
// services ignore such ends, and normal call IDs stay wire-compatible.
pub(crate) const CANCELLED: char = '\0';

pub(crate) fn boundary(agent: &str, p: &Value) -> Option<PageHook> {
    if p["agent_id"].is_string()
        || p["parent_tool_call_id"].is_string()
        || p["rootConversationId"]
            .as_str()
            .is_some_and(|id| Some(id) != p["conversationId"].as_str())
    {
        return None;
    }
    let event = ["hook_event_name", "hookEventName", "type", "event"]
        .into_iter()
        .find_map(|k| p[k].as_str())?;
    match (agent, event) {
        ("claude" | "codex", "UserPromptSubmit")
        | ("agy", "PreInvocation")
        | ("pi", "before_agent_start")
        | ("opencode", "session.execution.started") => Some(PageHook::PageBegin),
        ("claude", "StopFailure") | ("codex", "Interrupt") => {
            Some(PageHook::PageEnd { quiet: true })
        }
        ("claude" | "codex", "Stop")
        | ("agy", "Stop")
        | ("pi", "agent_before_settle")
        | (
            "opencode",
            "session.execution.succeeded"
            | "session.execution.interrupted"
            | "session.execution.failed",
        ) => {
            if agent == "agy" && p["fullyIdle"] == false && p["continuationActive"] != true {
                return None;
            }
            let quiet = p["stop_hook_active"] == true
                || p["continuationActive"] == true
                || p["fullyIdle"] == false
                || p["quiet"] == true
                || p["aborted"] == true
                || p["error"].as_str().is_some_and(|s| !s.is_empty())
                || matches!(
                    event,
                    "session.execution.interrupted" | "session.execution.failed"
                );
            Some(PageHook::PageEnd { quiet })
        }
        ("agy" | "claude" | "codex", "PreToolUse")
        | ("opencode", "tool.started")
        | ("pi", "tool_call")
        | ("claude", "PostToolUseFailure" | "PermissionDenied")
        | ("agy", "PostToolUse")
        | ("opencode", "tool.completed" | "tool.failed" | "tool.interrupted")
        | ("pi", "tool_result")
        | ("claude" | "codex", "PostToolUse") => {
            let failed = matches!(
                event,
                "PostToolUseFailure" | "PermissionDenied" | "tool.failed" | "tool.interrupted"
            ) || p["isError"] == true
                || p["is_interrupt"] == true
                || p["tool_response"]["is_error"] == true
                || p["tool_response"]["interrupted"] == true
                || p["error"].as_str().is_some_and(|s| !s.is_empty());
            let (tool, input) = match agent {
                "agy" => (&p["toolCall"]["name"], &p["toolCall"]["args"]),
                "pi" | "opencode" => (&p["tool"], &p["input"]),
                _ => (&p["tool_name"], &p["tool_input"]),
            };
            let tool = tool.as_str()?;
            let before = matches!(event, "PreToolUse" | "tool.started" | "tool_call");
            // Close the call before filtering unsuccessful edit receipts.
            if matches!(
                tool,
                "Bash" | "bash" | "exec_command" | "shell" | "run_command" | "run_shell_command"
            ) {
                let call = p["tool_use_id"]
                    .as_str()
                    .or(p["call"].as_str())
                    .or(p["toolCall"]["id"].as_str())
                    .unwrap_or("shell")
                    .to_owned();
                if call.starts_with(CANCELLED) {
                    return None;
                }
                return Some(if before {
                    PageHook::PageShellBegin { call }
                } else if failed {
                    PageHook::PageShellEnd {
                        call: format!("{CANCELLED}{call}"),
                    }
                } else {
                    PageHook::PageShellEnd { call }
                });
            }
            if before || failed {
                return None;
            }
            let cwd = p["cwd"].as_str().map(std::path::PathBuf::from);
            let cwd = cwd.map(|dir| {
                dir.join(input["workdir"].as_str().unwrap_or(""))
                    .to_string_lossy()
                    .into_owned()
            });
            Some(PageHook::PageWrites {
                paths: super::plan::paths(tool, input),
                cwd,
            })
        }
        _ => None,
    }
}

pub(crate) fn output(agent: &str, hook: &PageHook, answer: PageHookAnswer) -> Option<Value> {
    let text = answer.context?;
    Some(match agent {
        "claude" | "codex" if hook == &PageHook::PageBegin => {
            json!({"hookSpecificOutput":{"hookEventName":"UserPromptSubmit","additionalContext":text}})
        }
        "claude" => json!({"hookSpecificOutput":{"hookEventName":"Stop","additionalContext":text}}),
        "codex" => json!({"decision":"block", "reason":text}),
        "agy" => json!({"decision":"continue", "reason":text}),
        "pi" | "opencode" => json!({"context":text}),
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn unsuccessful_shells_close_the_call_but_failed_edits_never_count() {
        for (agent, event) in [
            (
                "claude",
                json!({"hook_event_name":"PostToolUseFailure","tool_name":"Bash","tool_use_id":"c","error":"Exit code 1","is_interrupt":true}),
            ),
            (
                "claude",
                json!({"hook_event_name":"PermissionDenied","tool_name":"Bash","tool_use_id":"c"}),
            ),
            (
                "codex",
                json!({"hook_event_name":"PostToolUse","tool_name":"Bash","tool_use_id":"c","tool_response":"exit code 1"}),
            ),
            (
                "agy",
                json!({"hookEventName":"PostToolUse","toolCall":{"name":"run_command","id":"c"},"error":"denied"}),
            ),
            (
                "pi",
                json!({"event":"tool_result","tool":"bash","call":"c","isError":true}),
            ),
            (
                "opencode",
                json!({"type":"tool.failed","tool":"shell","call":"c"}),
            ),
        ] {
            assert_eq!(
                boundary(agent, &event),
                Some(PageHook::PageShellEnd {
                    call: if agent == "codex" { "c" } else { "\0c" }.into()
                })
            );
        }
        assert_eq!(
            boundary(
                "pi",
                &json!({"event":"tool_result","tool":"edit","isError":true})
            ),
            None
        );
        assert_eq!(
            boundary("codex", &json!({"hook_event_name":"Interrupt"})),
            Some(PageHook::PageEnd { quiet: true })
        );
    }
}
