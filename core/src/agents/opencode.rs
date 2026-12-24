//! OpenCode (design §7), as `opencode` 2.3 runs it.
//!
//! Its terminal interface is a client of a server of its own, and takes
//! plugins that run inside it. A run is given one of Align52's: a file in
//! Align52's folder for this agent ([`Agent::files`]), named for that run
//! alone by `OPENCODE_CLI_CONFIG_CONTENT` ([`Agent::environment`]), which
//! OpenCode lays over the person's own `cli.json` without writing it. The
//! plugin hears the server's events for the session on screen and runs
//! `<exe> hook opencode` with each that counts on standard input, as the
//! server sent it, with what that event leaves out: the tool's name and
//! the last text said.
//!
//! | Event | Heard |
//! | --- | --- |
//! | the plugin is set up | `ready` |
//! | `session.inbox.enqueued` of what a person told it | `turn_started` with the prompt |
//! | `session.execution.started` | `turn_started` without a prompt: the turn that prompt opened goes on, or one starts by itself, as when a sub-agent is done |
//! | `session.tool.called` | `activity`, the tool and what it does |
//! | `permission.asked` | a permission request, reported at once |
//! | `form.created` | a question, reported at once |
//! | `permission.replied`, `form.replied`, `form.cancelled` | `continued` |
//! | `session.execution.succeeded` | `turn_finished` with the last text |
//! | `session.execution.failed` | `turn_failed` with the error |
//! | `session.execution.interrupted` | `turn_interrupted`; nothing when a new prompt took its place, which has said so |
//!
//! Each event's id is the one the server gave it, and the session's id is
//! the handle `--session` takes. A sub-agent is a session of its own, whose
//! events the plugin leaves out: what it asks, it asks in the terminal.
//!
//! Align52 only notices approvals and questions from OpenCode; the person
//! answers them in OpenCode's own terminal dialog.
//!
//! A run the core starts has a server of its own (`--standalone`), which
//! ends with its terminal: on the background service the interface uses
//! otherwise, a turn goes on after its terminal is gone. An adopted run also needs its own server for the session-scoped plan hook.

use std::ffi::OsString;
use std::path::Path;

use align52_proto::{Ask, Event, MAX_LINE, MAX_TEXT};
use serde_json::{Value, json};

use super::rules::Rules;
use super::{
    Agent, Caps, Detect, Heard, Payload, Run, WORDS, activity, fit, line, permission, said,
};

pub struct OpenCode;

/// The providers OpenCode said at its last check it is signed in to by a
/// plan: their ids, as its sign-in list names them, never a secret.
static PLANS: std::sync::RwLock<Vec<String>> = std::sync::RwLock::new(Vec::new());

/// [`PLANS`] as `(tool, provider)`, for counting a turn toward the plan's
/// agent (`usage::limits::paid_by`).
pub(crate) fn plans() -> Vec<(String, String)> {
    let plans = PLANS.read().unwrap_or_else(|e| e.into_inner());
    plans
        .iter()
        .map(|p| ("opencode".to_owned(), p.clone()))
        .collect()
}

/// The providers in `auth list --format json` whose every connection is a
/// stored sign-in whose method is a plan's ([`PLAN_METHODS`]). One with a
/// key beside it, stored or in the environment, is not: which of the two a
/// turn used cannot be read.
pub(crate) fn plans_of(listed: &[Value]) -> Vec<String> {
    let by_plan = |c: &Value| {
        c.get("type").and_then(Value::as_str) == Some("credential")
            && (c.get("method").and_then(Value::as_str)).is_some_and(|m| PLAN_METHODS.contains(&m))
    };
    (listed.iter())
        .filter(|i| {
            let connections = i.get("connections").and_then(Value::as_array);
            connections.is_some_and(|c| !c.is_empty() && c.iter().all(by_plan))
        })
        .filter_map(|i| Some(i.get("id")?.as_str()?.to_owned()))
        .collect()
}

/// The methods of a connection that is a plan's sign-in.
const PLAN_METHODS: &[&str] = &["oauth"];

impl OpenCode {
    fn resume_args(handle: &str) -> [String; 2] {
        ["--session".into(), handle.into()]
    }

    fn env(home: &Path, model: Option<&str>) -> Vec<(&'static str, String)> {
        let folder = home.join(FOLDER).to_string_lossy().into_owned();
        let settings = json!({ "plugins": [folder] });
        let original = std::env::var("OPENCODE_CONFIG_CONTENT").unwrap_or_else(|_| "{}".into());
        let server = (|| {
            let mut config = serde_json::from_str::<Value>(&original).ok()?;
            let obj = config.as_object_mut()?;
            obj.entry("plugins")
                .or_insert_with(|| json!([]))
                .as_array_mut()?
                .push(json!(home.join("board")));
            if let Some(model) = model {
                obj.insert("model".into(), json!(model));
            }
            Some(config.to_string())
        })()
        .unwrap_or_else(|| match model {
            Some(model) => json!({ "plugins": [home.join("board")], "model": model }).to_string(),
            None => original,
        });
        vec![
            ("OPENCODE_CLI_CONFIG_CONTENT", settings.to_string()),
            ("OPENCODE_CONFIG_CONTENT", server),
        ]
    }
}

#[rustfmt::skip]
pub const RULES: Rules = Rules {
    agent: "opencode",
    // `mini` is another interface, which takes no plugin of this kind.
    passthrough: &["acp", "api", "auth", "debug", "mcp", "mini", "models", "pair", "plugin",
        "reload", "run", "serve", "service", "session", "stats", "uninstall", "update", "upgrade"],
    noninteractive: &["-v", "--completions", "--completions=", "--wizard"],
    policy: &["--auto"],
    // Its own default stands: the permissions the person configured.
    default: &["--auto"],
    // The session it continues, where the task goes.
    taken: &["--continue", "--session", "--prompt"],
};

/// The plugin, with a placeholder where this program's path goes.
const PLUGIN: &str = include_str!("opencode.js");

/// Where the plugin is, below the agent's folder: a folder, since OpenCode
/// passes over a single file, with the part its terminal interface loads.
const FOLDER: &str = "plugin";

/// The tool with which it asks the person; its form is what asks.
const QUESTION: &str = "question";

/// The fields of a form a person fills in.
fn fields(form: &Value) -> Vec<&Value> {
    let all = form.get("fields").and_then(Value::as_array);
    let shown = |f: &&Value| f.get("hidden") != Some(&Value::Bool(true));
    all.into_iter().flatten().filter(shown).collect()
}

/// A form as a question noticed from OpenCode.
fn asked(request: String, form: &Value) -> Ask {
    let text = |value: &Value, key: &str| {
        let text = value.get(key)?.as_str()?.trim();
        (!text.is_empty()).then(|| text.to_owned())
    };
    let question = |f: &&Value| text(f, "description").or_else(|| text(f, "title"));
    let prompt = fields(form)
        .iter()
        .find_map(question)
        .or_else(|| text(form, "title"))
        .unwrap_or_else(|| "OpenCode asks you something".into());
    Ask {
        request,
        prompt: fit(&prompt, 2000),
        source: None,
    }
}

impl Agent for OpenCode {
    fn id(&self) -> &'static str {
        "opencode"
    }

    fn name(&self) -> &'static str {
        "OpenCode"
    }

    fn program(&self) -> &'static str {
        "opencode"
    }

    /// Not there yet: nothing of it has been run on Windows.
    fn supported(&self) -> bool {
        !cfg!(windows)
    }

    fn supports_effort(&self) -> bool {
        false
    }

    fn caps(&self) -> Caps {
        Caps {
            events: true,
            resume: true,
        }
    }

    /// Its terminal interface takes no model: a run is on the one the
    /// person last chose there, or the one their settings name.
    fn launch(&self, run: &Run) -> Vec<String> {
        let mut argv = vec![self.program().to_owned(), "--standalone".into()];
        if let Some(handle) = run.resume {
            argv.extend(Self::resume_args(handle));
        }
        // As one argument, so that a prompt may begin with a dash.
        if !run.prompt.is_empty() {
            argv.push(format!("--prompt={}", run.told(self)));
        }
        argv
    }

    fn resume_argv(&self, handle: &str, _model: Option<&str>) -> Option<Vec<String>> {
        let mut argv = vec![self.program().to_owned()];
        argv.extend(Self::resume_args(handle));
        Some(argv)
    }

    /// Nothing: the plugin is named by a variable.
    fn attach(&self, _: &Path, _: &Path) -> Vec<OsString> {
        Vec::new()
    }

    fn files(&self, exe: &Path) -> Vec<(&'static str, String)> {
        let exe = Value::from(exe.to_string_lossy()).to_string();
        vec![
            ("plugin/tui.js", PLUGIN.replace("\"@ALIGN52@\"", &exe)),
            (
                "board/server.js",
                include_str!("opencode-board.js").replace("\"@ALIGN52@\"", &exe),
            ),
        ]
    }

    /// The settings of its terminal interface for this run: the person's
    /// own, with the plugin's folder added.
    fn environment(&self, _: &Path, home: &Path) -> Vec<(&'static str, String)> {
        Self::env(home, None)
    }

    /// For a new launched session, passes a chosen model through
    /// `OPENCODE_CONFIG_CONTENT` alongside Align52's plugins: OpenCode's TUI
    /// reads the last config document's `model` before `model.json`'s recent
    /// list, and `--standalone` scopes this private server to the run alone.
    fn launch_environment(&self, run: &Run) -> Vec<(&'static str, String)> {
        let model = run.resume.is_none().then_some(run.model).flatten();
        Self::env(run.home, model)
    }

    /// The person's words after a rule, as Codex is told them.
    fn told(&self, brief: &str, words: &str) -> String {
        format!("{brief}\n\n---\n{WORDS}\n\n{words}")
    }

    /// Where its settings are when the person keeps them elsewhere or adds
    /// to them, which a server of the run's own reads. Its sign-ins are in
    /// its own store.
    fn variables(&self) -> &'static [&'static str] {
        &[
            "OPENCODE_CONFIG",
            "OPENCODE_CONFIG_CONTENT",
            "OPENCODE_CONFIG_DIR",
        ]
    }

    fn detect(&self) -> Detect {
        Detect {
            // "opencode v2.3.0"
            version: &["--version"],
            version_of: |out| {
                let last = out.split_whitespace().last()?;
                Some(last.trim_start_matches('v').to_owned())
            },
            // The accounts it keeps, as a JSON list, from a server of the
            // check's own: asked of its background service, it would start
            // one. An empty list says nothing either way: it runs without
            // an account, on the models it offers for free.
            account: &["auth", "list", "--standalone", "--format", "json"],
            account_of: |code, out| {
                let listed = serde_json::from_str::<Value>(out.trim()).ok();
                // Which providers a plan pays for, as this check says; none
                // known when it says nothing.
                let mut plans = PLANS.write().unwrap_or_else(|e| e.into_inner());
                let (Some(0), Some(Value::Array(listed))) = (code, listed) else {
                    plans.clear();
                    return (None, None);
                };
                *plans = plans_of(&listed);
                drop(plans);
                let connected = |i: &&Value| {
                    let connections = i.get("connections").and_then(Value::as_array);
                    connections.is_some_and(|c| !c.is_empty())
                };
                let names = listed.iter().filter(connected);
                let names: Vec<&str> = names.filter_map(|i| i.get("name")?.as_str()).collect();
                match names.is_empty() {
                    true => (None, None),
                    false => (Some(true), Some(line(&names.join(", "), 200))),
                }
            },
        }
    }

    fn event(&self, _: &[String], payload: &[u8]) -> Result<Option<Heard>, String> {
        let p = Payload::parse(payload)?;
        let Some(kind) = p.str("type") else {
            return Ok(None);
        };
        if kind == "ready" {
            return Ok(Some(said("ready".into(), false, None, Event::Ready)));
        }
        let (Some(id), Some(data)) = (p.str("id"), p.get("data")) else {
            return Ok(None);
        };
        let text = |key: &str| data.get(key)?.as_str().filter(|s| !s.is_empty());
        let form = data.get("form");
        let resume = text("sessionID").or_else(|| form?.get("sessionID")?.as_str());
        let event = match kind {
            "session.inbox.enqueued" => {
                let item = data.get("item").filter(|i| i["type"] == "user");
                let Some(told) = item.and_then(|i| i.get("payload")?.get("text")?.as_str()) else {
                    return Ok(None);
                };
                let prompt = Some(fit(told, MAX_TEXT));
                Event::TurnStarted { prompt }
            }
            "session.execution.started" => Event::TurnStarted { prompt: None },
            // Its form asks.
            "session.tool.called" if p.str("tool") == Some(QUESTION) => return Ok(None),
            "session.tool.called" => Event::Activity {
                text: activity(p.str("tool").unwrap_or("tool"), data.get("input")),
            },
            "permission.asked" => {
                let Some(request) = text("id") else {
                    return Ok(None);
                };
                let action = text("action").unwrap_or("act");
                let resources = data.get("resources").and_then(Value::as_array);
                let resources = resources.into_iter().flatten().filter_map(Value::as_str);
                let what = resources.collect::<Vec<_>>().join(", ");
                let input = match action {
                    "shell" => json!({ "command": what }),
                    _ => json!({ "path": what }),
                };
                let question = permission(self.name(), request.into(), action, Some(&input));
                Event::Question { question }
            }
            "form.created" => {
                let Some((form, request)) = form.and_then(|f| Some((f, f.get("id")?.as_str()?)))
                else {
                    return Ok(None);
                };
                Event::Question {
                    question: asked(request.into(), form),
                }
            }
            "permission.replied" | "form.replied" | "form.cancelled" => Event::Continued,
            "session.execution.succeeded" => Event::TurnFinished {
                answer: p.str("text").map(|a| fit(a, 512 << 10)),
            },
            "session.execution.failed" => {
                let error = data.get("error");
                let why = error.and_then(|e| e.get("message")?.as_str());
                let why = why.map(Into::into).or(error.map(Value::to_string));
                Event::TurnFailed {
                    error: why.map(|e| fit(&line(&e, 500), MAX_LINE)),
                }
            }
            // The prompt that took its place opened the next turn already.
            "session.execution.interrupted" if text("reason") == Some("superseded") => {
                return Ok(None);
            }
            "session.execution.interrupted" => Event::TurnInterrupted,
            _ => return Ok(None),
        };
        Ok(Some(said(id.into(), false, resume, event)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_provider_signed_in_by_plan_is_one_a_plan_pays_for() {
        // Made-up lists in the shape `auth list --format json` prints.
        let listed: Vec<Value> = serde_json::from_str(
            r#"[
              {"id":"openai","name":"OpenAI","connections":[{"type":"credential","id":"crd_a","label":"made-up","method":"key"}]},
              {"id":"anthropic","name":"Anthropic","connections":[]},
              {"id":"github-copilot","name":"GitHub Copilot","connections":[{"type":"credential","id":"crd_b","label":"made-up","method":"oauth"}]}
            ]"#,
        )
        .unwrap();
        // A key is never a plan.
        assert_eq!(plans_of(&listed), ["github-copilot"]);
        let plan: Vec<Value> = serde_json::from_str(
            r#"[{"id":"openai","name":"OpenAI","connections":[{"type":"credential","id":"crd_c","label":"made-up","method":"oauth"}]}]"#,
        )
        .unwrap();
        assert_eq!(plans_of(&plan), ["openai"]);
        // A connection that names no method says nothing.
        let unnamed: Vec<Value> =
            serde_json::from_str(r#"[{"id":"openai","connections":[{"type":"credential"}]}]"#)
                .unwrap();
        assert!(plans_of(&unnamed).is_empty());
        // A key beside the plan, stored or in the environment: which one a
        // turn used cannot be told, so neither counts.
        let both: Vec<Value> = serde_json::from_str(
            r#"[{"id":"openai","connections":[
                 {"type":"credential","id":"crd_d","label":"made-up","method":"oauth"},
                 {"type":"credential","id":"crd_e","label":"made-up","method":"key"}]},
               {"id":"github-copilot","connections":[
                 {"type":"credential","id":"crd_f","label":"made-up","method":"oauth"},
                 {"type":"environment","name":"MADE_UP_TOKEN"}]}]"#,
        )
        .unwrap();
        assert!(plans_of(&both).is_empty());
    }
}
