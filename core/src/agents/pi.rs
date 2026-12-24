//! Pi (design §7), the `pi` coding agent, as 1.5 runs it.
//!
//! Pi has no hooks a run is given as commands; it has extensions, modules it
//! loads and calls on its events. A run is given one of Align52's own with
//! `-e <home>/align52.mjs`, a file the core keeps in its own folder
//! ([`Agent::files`]), so nothing is written to `~/.pi` or to the project.
//! The extension runs `<exe> hook pi` once for each event, one after the
//! other, with a payload of its own making on standard input:
//!
//! | Event | Heard |
//! | --- | --- |
//! | `session_start` | `ready`; nothing while its model has no sign-in, so that the core goes on reading its terminal, which says so |
//! | `before_agent_start` | `turn_started` with the prompt |
//! | `tool_call` | `activity`, the tool and what it does |
//! | `ui_prompt_start` | a question answered in the terminal: a dialog of an extension waits for the person |
//! | `ui_prompt_end` | `continued` |
//! | `agent_settled` | `turn_finished` with the last message; `turn_interrupted` when it was aborted; `turn_failed` with the error its last message ended on |
//!
//! `agent_end` is not the end of a turn, since Pi may still try again or go
//! on with what was typed meanwhile: the extension keeps its last message
//! and sends it with `agent_settled`. What is typed while a turn runs is
//! part of that turn. Every payload carries the session's id, the handle
//! `--session` takes, and a number of the extension's own (`at`), which is
//! the event's id.
//!
//! Pi asks for no approval before it uses a tool, and has no tool with which
//! its model asks the person. An extension the person added may do either
//! with a dialog; such a dialog is heard and shown, and answered in Pi's
//! terminal, since nothing lets another extension answer it.
//!
//! “Agents on a local model”: the extension also registers the selected
//! chat-completions provider in this process when this run asks for it.

use std::ffi::OsString;
use std::path::Path;

use align52_proto::{Ask, Event, MAX_LINE};
use serde_json::Value;

use super::rules::Rules;
use super::{Agent, Caps, Choice, Detect, Heard, Payload, Prompt, Run, WORDS, activity};
use super::{fit, line, said, user_prompt};

pub struct Pi;

impl Pi {
    fn resume_args(handle: &str) -> [String; 2] {
        ["--session".into(), handle.into()]
    }
}

#[rustfmt::skip]
pub const RULES: Rules = Rules {
    agent: "pi",
    passthrough: &["auth", "config", "install", "list", "mcp", "remove", "uninstall", "update"],
    noninteractive: &["-p", "-v", "--mode", "--export", "--list-models"],
    // It asks for no approval: there is no policy to state, and none to add.
    policy: &[],
    default: &[],
    // The session it continues or forks, whether a project's own code is
    // read (the person's switch), its model; the task after `--`.
    taken: &["--session", "--fork", "--approve", "--no-approve", "--"],
};

/// The option that lets a run read its project's own `.pi`.
const PROJECT: &str = "project";

/// The extension, below Align52's folder for Pi.
const FILE: &str = "align52.mjs";

/// The extension. `EXE` is this program, as a JSON string.
const EXTENSION: &str = r#"// Align52's extension for Pi: it tells Align52 what this run does, by running
// Align52's hook once for each thing that happens, one after the other. It
// supplies board context when a turn starts. Align52 writes this file.
import { spawn } from "node:child_process";

const BORN = Date.now().toString(36);

export default function (pi) {
  // “Agents on a local model”: register this provider only in the selected run.
  const model = process.env.ALIGN52_PI_MODEL;
  if (model && process.env.ALIGN52_PI_URL) {
    pi.registerProvider("align52", {
      baseUrl: process.env.ALIGN52_PI_URL, apiKey: "$ALIGN52_MODEL_KEY", api: "openai-completions",
      models: [{ id: model, name: model, reasoning: false, input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 32768, maxTokens: 4096 }],
    });
  }
  // Older Pi versions parse '-' and '@' before handing positional messages to extensions.
  // Undo the one CLI escape only on the matching launch input.
  if (process.env.ALIGN52_PI_ESCAPED_PROMPT === "1") {
    const initial = process.argv.at(-1);
    let first = true;
    pi.on("input", (event) => {
      if (!first) return;
      first = false;
      if (event.text === initial && /^ [@-]/u.test(initial)) {
        return { action: "transform", text: initial.slice(1) };
      }
    });
  }
  let sent = Promise.resolve();
  let count = 0;
  let said = {};
  let pageContinued = false;
  const tell = (event, ctx, more) => {
    const session = ctx.sessionManager.getSessionId();
    const payload = JSON.stringify({ event, session, at: `${BORN}.${++count}`, ...more });
    sent = sent.then(() => new Promise(done => {
      const hook = spawn(__ALIGN52_EXE__, ["hook", "pi"], { stdio: ["pipe", "pipe", "ignore"] });
      let printed = "";
      hook.stdout.on("data", chunk => { printed += chunk; });
      hook.on("error", () => done({}));
      hook.on("close", () => { try { done(JSON.parse(printed)); } catch { done({}); } });
      hook.stdin.on("error", () => {});
      hook.stdin.end(payload);
    }));
    return sent;
  };
  // Session-scoped page-turn and reminder hook (Finding 18, no project files).
  const pages = (payload) => {
    if (!process.env.ALIGN52_TOKEN) return Promise.resolve({});
    return new Promise(done => {
      const hook = spawn(__ALIGN52_EXE__, ["hook", "pi", "pages"], { stdio: ["pipe", "pipe", "ignore"] });
      let printed = "";
      hook.stdout.on("data", chunk => { printed += chunk; });
      hook.on("error", () => done({}));
      hook.on("close", () => { try { done(JSON.parse(printed)); } catch { done({}); } });
      hook.stdin.on("error", () => {});
      hook.stdin.end(JSON.stringify(payload));
    });
  };
  pi.on("session_start", (event, ctx) => {
    const signed = !!ctx.model && ctx.modelRegistry.hasConfiguredAuth(ctx.model);
    tell("session_start", ctx, { reason: event.reason, signed });
  });
  let firstTurn = true;
  pi.on("before_agent_start", async (event, ctx) => {
    pageContinued = false;
    const first = firstTurn;
    firstTurn = false;
    const reply = await tell("before_agent_start", ctx, { prompt: event.prompt, first });
    const pageReply = await pages({ event: "before_agent_start" });
    const parts = [reply.context, pageReply.context].filter(Boolean);
    if (parts.length) return { message: { customType: "align52-board", content: parts.join("\n\n"), display: false } };
  });
  pi.on("tool_call", async (event, ctx) => {
    await tell("tool_call", ctx, { tool: event.toolName, input: event.input, cwd: ctx.cwd });
    if (event.toolName === "bash") {
      await pages({ event: "tool_call", tool: event.toolName, call: event.toolCallId, input: event.input, cwd: ctx.cwd });
    }
  });
  pi.on("tool_result", async (event, ctx) => {
    await tell("tool_result", ctx, { tool: event.toolName, input: event.input, isError: event.isError, cwd: ctx.cwd });
    if (!event.isError) {
      await pages({ event: "tool_result", tool: event.toolName, call: event.toolCallId, input: event.input, cwd: ctx.cwd });
    }
  });
  pi.on("agent_before_settle", async (event) => {
    if (pageContinued) return;
    const reply = await pages({ event: "agent_before_settle", aborted: event.aborted });
    if (reply.context) {
      pageContinued = true;
      return { entries: [...event.entries, { type: "custom_message", customType: "align52-pages", content: reply.context, display: false }], continue: true };
    }
  });
  pi.on("ui_prompt_start", (event, ctx) => tell("ui_prompt_start", ctx, { kind: event.kind, title: event.title }));
  pi.on("ui_prompt_end", (_event, ctx) => tell("ui_prompt_end", ctx));
  // The last thing it said in this run, and how that ended.
  pi.on("agent_end", async (event, ctx) => {
    const last = event.messages.findLast((message) => message.role === "assistant") ?? {};
    const text = (last.content ?? []).filter((part) => part.type === "text").map((part) => part.text);
    const requests = (ctx.sessionManager?.getBranch?.() ?? []).filter(entry => entry.type === "message" && entry.message.role === "assistant");
    const sessionTokens = requests.length && requests.every(entry => Number.isSafeInteger(entry.message.usage?.totalTokens))
      ? requests.reduce((n, entry) => n + entry.message.usage.totalTokens, 0) : undefined;
    said = { sessionTokens, totalTokens: last.usage?.totalTokens, stop: last.stopReason, error: last.errorMessage, text: text.join("\n") };
  });
  // Only now is the run over: after `agent_end` Pi may still try again.
  pi.on("agent_settled", (event, ctx) => tell("agent_settled", ctx, { aborted: event.aborted, ...said }));
  // What was told arrives before Pi exits.
  pi.on("session_shutdown", () => sent);
}
"#;

/// The dialog an extension shows and waits on in Pi's terminal.
fn dialog(request: String, p: &Payload) -> Ask {
    Ask {
        request,
        prompt: fit(
            p.str("title")
                .unwrap_or("Pi is waiting for you in its terminal"),
            2000,
        ),
        source: None,
    }
}

/// An error as a provider words it, without the part of a key some name in
/// it ("Incorrect API key provided: sk-…abcd", "Your api key: ****abcd is
/// invalid"): no part of one is kept.
fn unkeyed(error: &str) -> String {
    let keyed = |word: &str| word.contains("sk-") || word.starts_with("**");
    let words = error.split(' ').map(|word| match keyed(word) {
        true => "(a key)",
        false => word,
    });
    words.collect::<Vec<_>>().join(" ")
}

impl Agent for Pi {
    fn id(&self) -> &'static str {
        "pi"
    }

    fn name(&self) -> &'static str {
        "Pi"
    }

    fn program(&self) -> &'static str {
        "pi"
    }

    fn caps(&self) -> Caps {
        Caps {
            events: true,
            resume: true,
        }
    }

    /// Not there yet: nothing of it has been run on Windows.
    fn supported(&self) -> bool {
        !cfg!(windows)
    }

    fn options(&self) -> &'static [Choice] {
        &[Choice {
            id: PROJECT,
            name: "Load project extensions",
            allows: "Pi then loads the extensions, skills and settings in a project's .pi folder; \
                     an extension is that project's code, and runs as you.",
        }]
    }

    fn launch(&self, run: &Run) -> Vec<String> {
        let mut argv = vec![self.program().to_owned()];
        // Also for a resume, which is then on the model its session had.
        argv.extend(
            run.model
                .into_iter()
                .flat_map(|m| ["--model".into(), m.into()]),
        );
        if run.resume.is_none() {
            argv.extend(
                run.effort
                    .into_iter()
                    .flat_map(|e| ["--thinking".into(), e.into()]),
            );
        }
        let attached = self.attach(run.hook, run.home).into_iter();
        argv.extend(attached.map(|a| a.to_string_lossy().into_owned()));
        // Leave the project trust prompt to Pi unless the person opted in.
        let project = run.allows(self, PROJECT);
        if project {
            argv.push("--approve".into());
        }
        if let Some(handle) = run.resume {
            argv.extend(Self::resume_args(handle));
        }
        // Pi 0.73 rejects a standalone "--". Protect messages that Pi
        // would parse as a filename or option, including on resume.
        let told = run.told(self);
        let told = match told.starts_with(['@', '-']) {
            true => format!(" {told}"),
            false => told,
        };
        if !told.is_empty() {
            argv.push(told);
        }
        argv
    }

    fn launch_environment(&self, run: &Run) -> Vec<(&'static str, String)> {
        let mut env = self.environment(run.hook, run.home);
        if run.told(self).starts_with(['@', '-']) {
            env.push(("ALIGN52_PI_ESCAPED_PROMPT", "1".into()));
        }
        env
    }

    fn resume_argv(&self, handle: &str, model: Option<&str>) -> Option<Vec<String>> {
        let mut argv = vec![self.program().to_owned()];
        if let Some(model) = model {
            argv.extend(["--model".into(), model.into()]);
        }
        argv.extend(Self::resume_args(handle));
        Some(argv)
    }

    fn attach(&self, _: &Path, home: &Path) -> Vec<OsString> {
        vec!["-e".into(), home.join(FILE).into()]
    }

    fn files(&self, exe: &Path) -> Vec<(&'static str, String)> {
        let exe = Value::from(exe.to_string_lossy()).to_string();
        vec![(FILE, EXTENSION.replace("__ALIGN52_EXE__", &exe))]
    }

    /// The person's words after a rule, as Codex is told them.
    fn told(&self, brief: &str, words: &str) -> String {
        format!("{brief}\n\n---\n{WORDS}\n\n{words}")
    }

    /// The keys Pi's help names for the providers that take one key, for a
    /// person who signs it in that way and not with `/login`; the two
    /// folders it keeps its settings and its sessions in when moved; and
    /// the three with which a person keeps it from the network as it
    /// starts, so that what they turned off is not on again in Align52.
    /// Providers that need several variables (Azure, Bedrock, Cloudflare)
    /// are signed in through its own files.
    #[rustfmt::skip]
    fn variables(&self) -> &'static [&'static str] {
        &[
            "AI_GATEWAY_API_KEY", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_OAUTH_TOKEN",
            "ANT_LING_API_KEY", "BASETEN_API_KEY", "CEREBRAS_API_KEY", "DEEPSEEK_API_KEY",
            "FIREWORKS_API_KEY", "GEMINI_API_KEY", "GROQ_API_KEY", "KIMI_API_KEY", "META_API_KEY",
            "MINIMAX_API_KEY", "MISTRAL_API_KEY", "MOONSHOT_API_KEY", "NVIDIA_API_KEY",
            "OPENAI_API_KEY", "OPENCODE_API_KEY", "OPENROUTER_API_KEY", "QWEN_TOKEN_PLAN_API_KEY",
            "QWEN_TOKEN_PLAN_CN_API_KEY", "TOGETHER_API_KEY", "XAI_API_KEY", "XIAOMI_API_KEY",
            "XIAOMI_TOKEN_PLAN_AMS_API_KEY", "XIAOMI_TOKEN_PLAN_CN_API_KEY",
            "XIAOMI_TOKEN_PLAN_SGP_API_KEY", "ZAI_API_KEY", "ZAI_CODING_CN_API_KEY",
            "PI_CODING_AGENT_DIR", "PI_CODING_AGENT_SESSION_DIR", "PI_OFFLINE",
            "PI_SKIP_VERSION_CHECK", "PI_TELEMETRY",
        ]
    }

    /// What it shows in its terminal and waits on, or stops at, with no
    /// event to say so.
    fn prompts(&self) -> &'static [Prompt] {
        &[
            // A folder with a `.pi` of its own that it was not told to
            // trust. An explicit project option can opt in to its resources.
            Prompt {
                shows: "Trust project folder?",
                asks: "Pi is asking whether to trust this folder",
            },
            // With no sign-in for its model it starts all the same and
            // drops the prompt: a run started while detection could not tell.
            Prompt {
                shows: "Use /login to log into a provider",
                asks: "Pi is asking you to sign in",
            },
            // A conversation continued in another folder than it was in.
            Prompt {
                shows: "Fork this session into current directory?",
                asks: "Pi is asking whether to continue this conversation in another folder",
            },
        ]
    }

    fn detect(&self) -> Detect {
        Detect {
            // "1.5.2"
            version: &["--version"],
            version_of: |out| out.split_whitespace().next().map(Into::into),
            // It has no command that says whether it is signed in at all,
            // only one that asks about a provider one names. Listing its
            // models needs no network and lists those of the providers it
            // has a sign-in or a key for, a model to a line after a
            // heading; with none it says "No models available". The
            // providers are how it is signed in; no account is named.
            account: &["--offline", "--list-models"],
            account_of: |code, out| {
                let rows = out.lines().skip_while(|l| !l.starts_with("provider "));
                let mut providers: Vec<&str> = rows
                    .skip(1)
                    .filter_map(|row| row.split_whitespace().next())
                    .collect();
                providers.dedup();
                match code {
                    Some(0) if !providers.is_empty() => {
                        (Some(true), Some(line(&providers.join(", "), 80)))
                    }
                    Some(0) if out.contains("No models available") => (Some(false), None),
                    _ => (None, None),
                }
            },
        }
    }

    fn event(&self, _: &[String], payload: &[u8]) -> Result<Option<Heard>, String> {
        let p = Payload::parse(payload)?;
        let (Some(name), Some(at)) = (p.str("event"), p.str("at")) else {
            return Ok(None);
        };
        let id = format!("{name}:{at}");
        let event = match name {
            "session_start" if p.get("signed") == Some(&Value::Bool(false)) => return Ok(None),
            "session_start" => Event::Ready,
            "before_agent_start" => Event::TurnStarted {
                prompt: user_prompt(p.str("prompt")),
            },
            "tool_call" => Event::Activity {
                text: activity(p.str("tool").unwrap_or("a tool"), p.get("input")),
            },
            "ui_prompt_start" => Event::Question {
                question: dialog(id.clone(), &p),
            },
            "ui_prompt_end" => Event::Continued,
            "agent_settled" => match p.str("stop") {
                _ if p.get("aborted") == Some(&Value::Bool(true)) => Event::TurnInterrupted,
                Some("aborted") => Event::TurnInterrupted,
                Some("error") => Event::TurnFailed {
                    error: p
                        .str("error")
                        .map(|e| fit(&line(&unkeyed(e), 500), MAX_LINE)),
                },
                _ => Event::TurnFinished {
                    answer: p.str("text").map(|a| fit(a, 512 << 10)),
                },
            },
            _ => return Ok(None),
        };
        Ok(Some(said(id, false, p.str("session"), event)))
    }
}
