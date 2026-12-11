//! Claude Code (design §7), as `claude` 2.1 runs it.
//!
//! A run gets its hooks through `--settings` as JSON, so nothing is written
//! to the person's own settings, the session id is ours (`--session-id`),
//! and the approval policy is `--permission-mode auto`, as 1.2 had it. Its
//! hooks run `<exe> hook claude` with the payload on standard input.
//!
//! | Hook | Heard |
//! | --- | --- |
//! | `SessionStart` | `ready` |
//! | `UserPromptSubmit` | `turn_started` with the prompt |
//! | `PreToolUse` | `activity`, the tool and what it does |
//! | `PermissionRequest` | a permission request: a confirm question the hook waits on |
//! | `PermissionRequest` of `AskUserQuestion` | its one question, with its options as choices, waited on; with several questions or many answers, a question answered in the terminal |
//! | `PostToolUse` of `AskUserQuestion` | `continued` |
//! | `Notification` `elicitation_dialog` | a question answered in the terminal |
//! | `Stop` | `turn_finished` with the last message |
//! | `StopFailure` | `turn_failed` with the error |
//!
//! Each event's id is the hook's name with the prompt id Claude Code gives
//! every hook of a turn, and the tool call's id where there is one, so a
//! repeat is ignored. Claude Code numbers no turns, so none is sent. A
//! payload with `agent_id` comes from a sub-agent. Every payload carries
//! the session id, the handle `--resume` takes.
//!
//! A `PermissionRequest` hook may decide (the trial of design §14 D): Claude
//! Code shows its own dialog in the terminal meanwhile, and the first answer,
//! the person's in the terminal or the hook's, is taken. The hook allows or
//! denies with `hookSpecificOutput.decision`, and answers `AskUserQuestion`
//! by allowing it with its input and `answers`, the question's text mapped
//! to the chosen option's label or to the text given.

use std::ffi::OsString;
use std::path::Path;

use align52_proto::{Answer, Ask, Event, MAX_LINE, QuestionKind, ReplyVia, Response};
use serde_json::{Value, json};

use super::rules::Rules;
use super::{
    Agent, Caps, Detect, Heard, Payload, Prompt, Run, WORDS, activity, digest, fit, line,
    permission, quoted, said, user_prompt,
};

pub struct Claude;

#[rustfmt::skip]
pub const RULES: Rules = Rules {
    agent: "claude",
    passthrough: &["auth", "doctor", "install", "mcp", "plugin", "plugins", "setup-token",
        "update", "upgrade", "help"],
    noninteractive: &["-p"],
    policy: &["--permission-mode", "--dangerously-skip-permissions", "--permission-prompt-tool"],
    default: &["--dangerously-skip-permissions"],
    // Another conversation, its session's id, the settings its hooks are in,
    // its model; the task after `--`.
    #[rustfmt::skip]
    taken: &["-c", "--continue", "-r", "--resume", "--session-id", "--settings", "--"],
};

/// Seconds a hook that asked may wait for the person before Claude Code
/// gives up on it and leaves the answer to its own dialog.
pub const WAIT: u32 = 600;

/// The hook events a run reports, with the seconds Claude Code lets each run.
const HOOKS: &[(&str, u32)] = &[
    ("SessionStart", 30),
    ("UserPromptSubmit", 30),
    ("PreToolUse", 30),
    ("PostToolUse", 30),
    ("PermissionRequest", WAIT),
    ("Notification", 30),
    ("Stop", 30),
    ("StopFailure", 30),
];

const QUESTION: &str = "AskUserQuestion";

impl Claude {
    fn resume_args(handle: &str) -> [String; 2] {
        ["--resume".into(), handle.into()]
    }

    /// `--settings` with the hooks. When Claude Code did not answer
    /// `get_usage` (`usage.rs`), also a status line that passes its limits
    /// on, unless the person has a status line of their own in their
    /// settings or the project's (`home` is Align52's folder for it, `cwd`
    /// where it runs).
    fn settings(exe: &Path, home: &Path, cwd: Option<&Path>) -> String {
        let command = format!("{} hook claude", quoted(exe));
        let hooks: serde_json::Map<String, Value> = (HOOKS.iter())
            .map(|(name, timeout)| {
                let hook = json!({ "type": "command", "command": command, "timeout": timeout });
                ((*name).to_owned(), json!([{ "hooks": [hook] }]))
            })
            .collect();
        let mut settings = json!({ "hooks": hooks });
        if home.join(crate::usage::STATUS_LINE).is_file() && !crate::usage::own_status_line(cwd) {
            let line = format!("{command} status-line");
            settings["statusLine"] = json!({ "type": "command", "command": line });
        }
        settings.to_string()
    }

    /// The question `AskUserQuestion` asks, when the hook can wait on it:
    /// one question with one answer.
    fn question(input: Option<&Value>) -> Option<(&str, Vec<String>)> {
        let [question] = input?.get("questions")?.as_array()?.as_slice() else {
            return None;
        };
        if question.get("multiSelect") == Some(&Value::Bool(true)) {
            return None;
        }
        let text = question.get("question")?.as_str()?;
        let labels = (question.get("options")?.as_array()?.iter())
            .filter_map(|o| Some(o.get("label")?.as_str()?.to_owned()))
            .collect();
        Some((text, labels))
    }

    /// The key of an `AskUserQuestion` call: its turn and its questions,
    /// which its permission request and its result both carry.
    fn request(turn: &str, input: Option<&Value>) -> String {
        let questions = input.and_then(|i| i.get("questions"));
        let questions = questions.map(Value::to_string).unwrap_or_default();
        format!("{QUESTION}:{turn}:{}", digest(&[questions.as_bytes()]))
    }

    /// `AskUserQuestion` heard through its permission request.
    fn asked(request: String, input: Option<&Value>) -> Result<Ask, Ask> {
        match Self::question(input) {
            Some((text, labels)) => {
                let detail = (input.and_then(|i| i["questions"][0]["options"].as_array()))
                    .map(|options| {
                        let lines = options.iter().filter_map(|o| {
                            let label = o.get("label")?.as_str()?;
                            let about = o.get("description").and_then(Value::as_str);
                            Some(about.map_or(label.into(), |a| format!("{label}: {a}")))
                        });
                        lines.collect::<Vec<_>>().join("\n")
                    })
                    .filter(|d| !d.is_empty());
                let kind = match labels.is_empty() {
                    true => QuestionKind::Text,
                    false => QuestionKind::Choice {
                        choices: labels.iter().map(|l| fit(l, 200)).collect(),
                    },
                };
                Ok(Ask {
                    request,
                    kind,
                    prompt: fit(text, 2000),
                    detail: detail.map(|d| fit(&d, 16 << 10)),
                    source: None,
                })
            }
            None => {
                let texts: Vec<&str> = (input.and_then(|i| i.get("questions")?.as_array()))
                    .into_iter()
                    .flatten()
                    .filter_map(|q| q.get("question")?.as_str())
                    .collect();
                let prompt = texts
                    .first()
                    .copied()
                    .unwrap_or("Claude Code asks you something");
                Err(Ask {
                    request,
                    kind: QuestionKind::Text,
                    prompt: fit(prompt, 2000),
                    detail: (texts.len() > 1).then(|| fit(&texts.join("\n"), 16 << 10)),
                    source: None,
                })
            }
        }
    }
}

impl Agent for Claude {
    fn id(&self) -> &'static str {
        "claude"
    }

    fn name(&self) -> &'static str {
        "Claude Code"
    }

    fn program(&self) -> &'static str {
        "claude"
    }

    fn caps(&self) -> Caps {
        Caps {
            events: true,
            resume: true,
            permissions: Some(ReplyVia::Core),
            questions: Some(ReplyVia::Core),
        }
    }

    fn launch(&self, run: &Run) -> Vec<String> {
        let mut argv = vec![self.program().to_owned()];
        // As 1.2: a resumed conversation keeps its model and effort.
        if run.resume.is_none() {
            argv.extend(
                run.model
                    .into_iter()
                    .flat_map(|m| ["--model".into(), m.into()]),
            );
            argv.extend(
                run.effort
                    .into_iter()
                    .flat_map(|e| ["--effort".into(), e.into()]),
            );
        }
        argv.extend([
            "--settings".into(),
            Self::settings(run.hook, run.home, Some(run.cwd)),
        ]);
        match run.resume {
            Some(handle) => argv.extend(Self::resume_args(handle)),
            None => argv.extend(["--session-id".into(), run.session.uuid().to_string()]),
        }
        if !run.prompt.is_empty() {
            argv.extend(["--".into(), run.told(self)]);
        }
        argv
    }

    fn resume_argv(&self, handle: &str, _model: Option<&str>) -> Option<Vec<String>> {
        let mut argv = vec![self.program().to_owned()];
        argv.extend(Self::resume_args(handle));
        Some(argv)
    }

    /// The run a shim adopts runs where the shim was started.
    fn attach(&self, exe: &Path, home: &Path) -> Vec<OsString> {
        let cwd = std::env::current_dir().ok();
        vec![
            "--settings".into(),
            Self::settings(exe, home, cwd.as_deref()).into(),
        ]
    }

    /// The person's words in a tag, which Claude reads as a quoted document.
    fn told(&self, brief: &str, words: &str) -> String {
        format!("{brief}\n\n{WORDS}\n<persons_words>\n{words}\n</persons_words>")
    }

    /// Its sign-in when it is not in the keychain: an API key, the
    /// long-lived token `claude setup-token` makes for a subscription, and
    /// the folder it keeps its sign-in and settings in when moved.
    fn variables(&self) -> &'static [&'static str] {
        &[
            "ANTHROPIC_API_KEY",
            "CLAUDE_CODE_OAUTH_TOKEN",
            "CLAUDE_CONFIG_DIR",
        ]
    }

    /// Its folder-trust dialog, which it shows before anything else in a
    /// folder it does not trust, and before any hook runs (design §7: it has
    /// no way to trust a folder for one run).
    fn prompts(&self) -> &'static [Prompt] {
        &[
            Prompt {
                shows: "Yes, I trust this folder",
                asks: "Claude Code is asking whether to trust this folder",
            },
            Prompt {
                shows: "Do you want to use this API key?",
                asks: "Claude Code is asking which sign-in to use",
            },
            Prompt {
                shows: "Yes, I accept",
                asks: "Claude Code is asking you to confirm its permission mode",
            },
            Prompt {
                shows: "Use this MCP server",
                asks: "Claude Code is asking you to approve a project MCP server",
            },
            Prompt {
                shows: "new MCP servers found in this project",
                asks: "Claude Code is asking you to approve project MCP servers",
            },
            Prompt {
                shows: "Choose the text style",
                asks: "Claude Code is asking you to choose its terminal theme",
            },
            Prompt {
                shows: "Select login method",
                asks: "Claude Code is asking you to sign in",
            },
            Prompt {
                shows: "WARNING: Loading development channels",
                asks: "Claude Code is asking you to approve development channels",
            },
            Prompt {
                shows: "Trust these hooks",
                asks: "Claude Code is asking you to review project hooks",
            },
        ]
    }

    fn detect(&self) -> Detect {
        Detect {
            // "2.1.326 (Claude Code)"
            version: &["--version"],
            version_of: |out| out.split_whitespace().next().map(Into::into),
            account: &["auth", "status", "--json"],
            account_of: |_, out| match serde_json::from_str::<Value>(out.trim()) {
                Ok(status) => {
                    let signed_in = status.get("loggedIn").and_then(Value::as_bool);
                    let who = ["email", "authMethod", "apiProvider"]
                        .iter()
                        .find_map(|key| status.get(key)?.as_str().filter(|s| !s.is_empty()));
                    (signed_in, signed_in.filter(|s| *s).and(who.map(Into::into)))
                }
                // A failed check may mean the credential store could not be read.
                Err(_) => (None, None),
            },
        }
    }

    fn event(&self, _: &[String], payload: &[u8]) -> Result<Option<Heard>, String> {
        let p = Payload::parse(payload)?;
        let Some(name) = p.str("hook_event_name") else {
            return Ok(None);
        };
        let subagent = p.str("agent_id").is_some();
        let resume = p.str("session_id");
        // The turn's id; a payload without one is told apart by its content.
        let turn = p.str("prompt_id").map(Into::into);
        let turn = turn.unwrap_or_else(|| digest(&[payload]));
        let tool = p.str("tool_name").unwrap_or_default();
        let input = p.get("tool_input");
        let call = p.str("tool_use_id").unwrap_or_default();
        let heard = match name {
            "SessionStart" => {
                let source = p.str("source").unwrap_or("startup");
                let id = format!("{name}:{}:{source}", resume.unwrap_or_default());
                said(id, subagent, resume, Event::Ready)
            }
            "UserPromptSubmit" => {
                let prompt = user_prompt(p.str("prompt"));
                let id = format!("{name}:{turn}");
                said(id, subagent, resume, Event::TurnStarted { prompt })
            }
            // Its permission request asks.
            "PreToolUse" if tool == QUESTION => return Ok(None),
            "PreToolUse" => {
                let text = activity(tool, input);
                said(
                    format!("{name}:{call}"),
                    subagent,
                    resume,
                    Event::Activity { text },
                )
            }
            // Answered, in the terminal or through its hook: a hook that
            // still waits on it is told it was answered in the terminal.
            "PostToolUse" if tool == QUESTION => {
                let request = Some(Self::request(&turn, input));
                said(
                    format!("{name}:{call}"),
                    subagent,
                    resume,
                    Event::Continued { request },
                )
            }
            // A sub-agent's request is the sub-agent's, which the core does not
            // follow (design §5, the guards): no hook waits for it, and
            // Claude Code asks in its own terminal.
            "PermissionRequest" if subagent => return Ok(None),
            "PermissionRequest" if tool == QUESTION => {
                let request = Self::request(&turn, input);
                match Self::asked(request.clone(), input) {
                    Ok(ask) => Heard::Wait(ask),
                    Err(ask) => {
                        let event = Event::Question { question: ask };
                        said(request, subagent, resume, event)
                    }
                }
            }
            "PermissionRequest" => {
                let what = input.map(Value::to_string).unwrap_or_default();
                let what = digest(&[tool.as_bytes(), what.as_bytes()]);
                let request = format!("{name}:{turn}:{what}");
                Heard::Wait(permission(self.name(), request, tool, input))
            }
            "Notification" if p.str("notification_type") == Some("elicitation_dialog") => {
                let message = p.str("message").unwrap_or("An MCP server asks for input");
                let request = format!("elicitation:{turn}:{}", digest(&[message.as_bytes()]));
                let ask = Ask {
                    request: request.clone(),
                    kind: QuestionKind::Text,
                    prompt: fit(message, 2000),
                    detail: None,
                    source: None,
                };
                said(request, subagent, resume, Event::Question { question: ask })
            }
            "Stop" => {
                let answer = p.str("last_assistant_message").map(|a| fit(a, 512 << 10));
                said(
                    format!("{name}:{turn}"),
                    subagent,
                    resume,
                    Event::TurnFinished { answer },
                )
            }
            "StopFailure" => {
                let error = ["error_details", "error"]
                    .iter()
                    .find_map(|key| match p.get(key)? {
                        Value::String(s) => Some(s.clone()),
                        Value::Null => None,
                        other => Some(other.to_string()),
                    })
                    .map(|e| fit(&line(&e, 500), MAX_LINE));
                said(
                    format!("{name}:{turn}"),
                    subagent,
                    resume,
                    Event::TurnFailed { error },
                )
            }
            _ => return Ok(None),
        };
        Ok(Some(heard))
    }

    fn reply(&self, _: &[String], payload: &[u8], answer: &Answer) -> Option<String> {
        let p = Payload::parse(payload).ok()?;
        if p.str("hook_event_name") != Some("PermissionRequest") {
            return None;
        }
        let input = p.get("tool_input");
        let deny = |message: &str| json!({ "behavior": "deny", "message": message });
        let decision = if p.str("tool_name") == Some(QUESTION) {
            let (question, labels) = Self::question(input)?;
            let said = match &answer.response {
                Response::Choice { choice } => labels.get(*choice as usize)?.clone(),
                Response::Text { text } => text.clone(),
                Response::Deny => return Some(output(deny("The person chose not to answer."))),
                Response::Affirm | Response::Terminal => return None,
            };
            let mut updated = input.cloned().unwrap_or_else(|| json!({}));
            updated["answers"] = json!({ question: said });
            json!({ "behavior": "allow", "updatedInput": updated })
        } else {
            match &answer.response {
                Response::Affirm => json!({ "behavior": "allow" }),
                Response::Deny => deny("The person denied this in Align52."),
                // "No, and tell Claude what to do differently".
                Response::Text { text } => deny(text),
                Response::Choice { .. } | Response::Terminal => return None,
            }
        };
        Some(output(decision))
    }
}

fn output(decision: Value) -> String {
    json!({
        "hookSpecificOutput": { "hookEventName": "PermissionRequest", "decision": decision }
    })
    .to_string()
}
