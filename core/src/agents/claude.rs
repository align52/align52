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
//! | `PostToolUse` | `continued` |
//! | `PermissionRequest` | a permission request, reported at once with no decision so Claude Code shows its own prompt |
//! | `PermissionRequest` of `AskUserQuestion` | a question, reported at once with no decision |
//! | `Notification` `elicitation_dialog` | a question, reported at once |
//! | `Stop` | `turn_finished` with the last message |
//! | `StopFailure` | `turn_failed` with the error |
//!
//! Each event's id is the hook's name with the prompt id Claude Code gives
//! every hook of a turn, and the tool call's id where there is one, so a
//! repeat is ignored. Claude Code numbers no turns, so none is sent. A
//! payload with `agent_id` comes from a sub-agent. Every payload carries
//! the session id, the handle `--resume` takes.
//!
//! Align52 never decides a `PermissionRequest` hook: it reports the request
//! and exits at once with nothing on standard output so Claude Code shows its
//! own prompt in the terminal.

use std::ffi::OsString;
use std::path::Path;

use align52_proto::{Ask, Event, MAX_LINE};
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

/// The hook events a run reports, with the seconds Claude Code lets each run.
const HOOKS: &[(&str, u32)] = &[
    ("SessionStart", 30),
    ("UserPromptSubmit", 30),
    ("PreToolUse", 30),
    ("PostToolUse", 30),
    ("PermissionRequest", 30),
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

    /// The key of an `AskUserQuestion` call: its turn and its questions.
    fn request(turn: &str, input: Option<&Value>) -> String {
        let questions = input.and_then(|i| i.get("questions"));
        let questions = questions.map(Value::to_string).unwrap_or_default();
        format!("{QUESTION}:{turn}:{}", digest(&[questions.as_bytes()]))
    }

    /// `AskUserQuestion` heard through its permission request.
    fn asked(request: String, input: Option<&Value>) -> Ask {
        let prompt = (input.and_then(|i| i.get("questions")?.as_array()))
            .into_iter()
            .flatten()
            .find_map(|q| q.get("question")?.as_str())
            .unwrap_or("Claude Code asks you something");
        Ask {
            request,
            prompt: fit(prompt, 2000),
            source: None,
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

    /// Claude Code repaints its screen in synchronized frames (mode 2026), so
    /// that none is seen half drawn, only in a terminal it knows by name or
    /// one that answers the question of the kitty keyboard protocol. The
    /// window's terminal shows such frames whole and is neither: this
    /// variable of Claude Code's own says that it does.
    fn environment(&self, _: &Path, _: &Path) -> Vec<(&'static str, String)> {
        vec![("CLAUDE_CODE_FORCE_SYNC_OUTPUT", "1".into())]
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
            // Tool ran or failed: any pending attention for this turn ends.
            "PostToolUse" | "PostToolUseFailure" => {
                said(format!("{name}:{call}"), subagent, resume, Event::Continued)
            }
            // A sub-agent's request is the sub-agent's, which the core does not
            // follow (design §5, the guards).
            "PermissionRequest" if subagent => return Ok(None),
            "PermissionRequest" if tool == QUESTION => {
                let request = Self::request(&turn, input);
                let ask = Self::asked(request.clone(), input);
                said(request, subagent, resume, Event::Question { question: ask })
            }
            "PermissionRequest" => {
                let what = input.map(Value::to_string).unwrap_or_default();
                let what = digest(&[tool.as_bytes(), what.as_bytes()]);
                let request = format!("{name}:{turn}:{what}");
                let ask = permission(self.name(), request.clone(), tool, input);
                said(request, subagent, resume, Event::Question { question: ask })
            }
            "Notification" if p.str("notification_type") == Some("elicitation_dialog") => {
                let message = p.str("message").unwrap_or("An MCP server asks for input");
                let request = format!("elicitation:{turn}:{}", digest(&[message.as_bytes()]));
                let ask = Ask {
                    request: request.clone(),
                    prompt: fit(message, 2000),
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
}
