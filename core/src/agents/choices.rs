//! Live reading, caching and background refresh of each agent's available
//! models and reasoning effort levels (`AgentHealth.choices`).
//!
//! Every model list and effort list comes from the installed agent at runtime
//! — never a hardcoded table. A missing program, a failed command, or an empty
//! result leaves `choices` as `None` for that agent and never errors to the
//! person.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use align52_proto::{AgentChoices, ModelChoice, Time};
use serde_json::Value;

use crate::serve::Core;

use super::Agent;

/// Maximum time any single choices command may run before it is killed.
pub const TIMEOUT: Duration = Duration::from_secs(5);
/// How long cached choices stay fresh before a background refresh runs (10 min).
pub const MAX_AGE_MS: u64 = 10 * 60 * 1000;
/// How often the service checks whether any cached agent choices aged out.
const POLL_INTERVAL: Duration = Duration::from_secs(60);

/// Per-core cache metadata for background choices reads.
#[derive(Default)]
pub struct Cache {
    in_flight: HashSet<&'static str>,
    read_at: HashMap<&'static str, Time>,
    pending_force: HashSet<&'static str>,
    /// Effort levels parsed live from the agent's CLI `--help` (retained even
    /// when `AgentChoices.efforts` is empty because every grouped model carries
    /// its own `efforts`).
    efforts: HashMap<&'static str, Vec<String>>,
}

/// Whether this agent has a live choices reader.
fn has_reader(id: &str) -> bool {
    matches!(id, "codex" | "claude" | "agy" | "opencode" | "pi")
}

/// Starts the periodic staleness check that refreshes choices older than
/// [`MAX_AGE_MS`] while the core is running. Holds only a weak reference so it
/// never keeps an idle core alive.
pub(crate) fn start(core: &Core) {
    let me = core.me.clone();
    crate::serve::slow::spawn("agents.choices", async move {
        loop {
            tokio::time::sleep(POLL_INTERVAL).await;
            let Some(core) = me.upgrade() else { return };
            let mut core = core.borrow_mut();
            let listed: Vec<&'static dyn Agent> = core
                .listed_agent_ids()
                .into_iter()
                .filter_map(|id| super::live(&id))
                .collect();
            if !listed.is_empty() {
                refresh(&mut core, &listed, false);
            }
        }
    });
}

/// Triggers off-thread choices reads for `agents` whose cache is missing,
/// older than [`MAX_AGE_MS`], or forced (`force == true`, e.g. explicit
/// `agents.detect` or changed `agent_commands`). Never blocks the service loop.
pub(crate) fn refresh(core: &mut Core, agents: &[&'static dyn Agent], force: bool) {
    let now = core.seams.now();
    for &agent in agents {
        let id = agent.id();
        if !has_reader(id) {
            continue;
        }
        let Some(row) = core.detected(id) else {
            continue;
        };
        if !row.installed || !row.supported {
            if core.set_agent_choices(id, None).unwrap_or(false) {
                crate::usage::touched(core);
            }
            core.choices.read_at.remove(id);
            core.choices.efforts.remove(id);
            continue;
        }
        let stale = match core.choices.read_at.get(id) {
            Some(&last) => now.get().saturating_sub(last.get()) >= MAX_AGE_MS,
            None => true,
        };
        if !force && !stale {
            continue;
        }
        if core.choices.in_flight.contains(id) {
            if force {
                core.choices.pending_force.insert(id);
            }
            continue;
        }
        core.choices.in_flight.insert(id);
        let read_time = now;
        crate::calls::aside(
            core,
            move || read_with_efforts(agent, read_time),
            move |core, found| {
                core.choices.in_flight.remove(id);
                let completed = core.seams.now();
                core.choices.read_at.insert(id, completed);
                let (choices, extra_efforts) = found.unwrap_or((None, Vec::new()));
                if extra_efforts.is_empty() {
                    core.choices.efforts.remove(id);
                } else {
                    core.choices.efforts.insert(id, extra_efforts);
                }
                let choices = choices.map(|mut c| {
                    c.read = completed;
                    c
                });
                if core.set_agent_choices(id, choices).unwrap_or(false) {
                    crate::usage::touched(core);
                }
                if core.choices.pending_force.remove(id) {
                    refresh(core, &[agent], true);
                }
            },
        );
    }
}

/// All live effort levels known for `agent` from its cached `AgentChoices`
/// (agent-wide, per-model, and default) plus any `--help` effort list retained
/// from the last choices read.
pub(crate) fn effort_levels(core: &Core, agent: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut push = |level: &str| {
        let level = level.trim();
        if !level.is_empty() && !out.iter().any(|e| e.eq_ignore_ascii_case(level)) {
            out.push(level.to_owned());
        }
    };
    if let Some(choices) = core.detected(agent).and_then(|h| h.choices.as_ref()) {
        for e in &choices.efforts {
            push(e);
        }
        for m in &choices.models {
            for e in &m.efforts {
                push(e);
            }
        }
        if let Some(e) = &choices.default_effort {
            push(e);
        }
    }
    if let Some(extra) = core.choices.efforts.get(agent) {
        for e in extra {
            push(e);
        }
    }
    out
}

/// The efforts offered for `model` (or `choices.default_model` when `model` is
/// `None`). A model's own `efforts` win over the agent-wide `efforts`; when
/// both are empty no effort is offered.
pub fn offered_efforts<'a>(choices: &'a AgentChoices, model: Option<&str>) -> &'a [String] {
    let id = model.or(choices.default_model.as_deref());
    if let Some(found) = id.and_then(|id| choices.models.iter().find(|m| m.id == id))
        && !found.efforts.is_empty()
    {
        return &found.efforts;
    }
    &choices.efforts
}

/// Checks whether `effort` is valid for `agent` and `model` given its cached
/// `choices`. Always refuses effort for agents that never accept one (such as
/// OpenCode). When `choices` is `None` for an effort-capable agent, allows the
/// launch so a not-yet-completed read never blocks a person.
pub fn validate_effort(
    agent: &dyn Agent,
    choices: Option<&AgentChoices>,
    model: Option<&str>,
    effort: &str,
) -> Result<(), String> {
    if !agent.supports_effort() {
        return Err(format!("{} does not offer effort levels.", agent.name()));
    }
    let Some(choices) = choices else {
        return Ok(());
    };
    let offered = offered_efforts(choices, model);
    if offered.iter().any(|e| e == effort) {
        return Ok(());
    }
    let target = model.or(choices.default_model.as_deref()).and_then(|id| {
        choices
            .models
            .iter()
            .find(|m| m.id == id)
            .map(|m| m.label.as_str())
            .or(Some(id))
    });
    if offered.is_empty() {
        return Err(match target {
            Some(m) => format!("{} model {m} does not offer effort levels.", agent.name()),
            None => format!("{} does not offer effort levels.", agent.name()),
        });
    }
    Err(match target {
        Some(m) => format!(
            "{} does not offer effort “{effort}” for {m} (available: {}).",
            agent.name(),
            offered.join(", ")
        ),
        None => format!(
            "{} does not offer effort “{effort}” (available: {}).",
            agent.name(),
            offered.join(", ")
        ),
    })
}

/// Reads live choices for `agent` using the current home directory and PATH.
/// Returns `None` when the program is missing, unsupported, or nothing can be
/// read.
pub fn read(agent: &dyn Agent, now: Time) -> Option<AgentChoices> {
    read_with_efforts(agent, now).0
}

fn read_with_efforts(agent: &dyn Agent, now: Time) -> (Option<AgentChoices>, Vec<String>) {
    if !agent.supported() {
        return (None, Vec::new());
    }
    let Ok(start) = super::started(agent) else {
        return (None, Vec::new());
    };
    let home = crate::terminal::home();
    if agent.id() == "agy" {
        return read_agy_with_efforts(&start, &home, now);
    }
    (read_with(agent.id(), &start, &home, now), Vec::new())
}

/// Reads live choices for `id` with an explicit start command and `home`
/// folder (for tests using temporary HOME directories and fake executables).
pub fn read_with(id: &str, start: &super::Start, home: &Path, now: Time) -> Option<AgentChoices> {
    match id {
        "codex" => {
            let dir = env_dir("CODEX_HOME").unwrap_or_else(|| home.join(".codex"));
            read_codex(&dir, now)
        }
        "claude" => read_claude(start, home, now),
        "agy" => read_agy(start, home, now),
        "opencode" => read_opencode(start, home, now),
        "pi" => read_pi(start, home, now),
        _ => None,
    }
}

/// An optional directory override from the environment; ignored in `fixtures`
/// builds so tests isolate cleanly via `HOME` / `USERPROFILE`.
fn env_dir(name: &str) -> Option<PathBuf> {
    (!cfg!(feature = "fixtures"))
        .then(|| std::env::var_os(name).filter(|v| !v.is_empty()))
        .flatten()
        .map(PathBuf::from)
}

/// Runs `start` with `args` under [`TIMEOUT`], returning stdout if exit 0.
fn run_stdout(start: &super::Start, args: &[&str]) -> Option<String> {
    let (code, [stdout, _]) = super::checks::output_with_limit(start, args, TIMEOUT).ok()?;
    (code == Some(0)).then_some(stdout)
}

/// Runs `start` with `--help` under [`TIMEOUT`], returning whichever stream
/// holds the help text (some CLIs write `--help` to stderr).
fn run_help(start: &super::Start) -> Option<String> {
    let (code, [stdout, stderr]) =
        super::checks::output_with_limit(start, &["--help"], TIMEOUT).ok()?;
    // Go's flag package may exit 0 or 2 on --help; accept either when non-empty.
    if !matches!(code, Some(0 | 2)) {
        return None;
    }
    if !stdout.trim().is_empty() {
        Some(stdout)
    } else if !stderr.trim().is_empty() {
        Some(stderr)
    } else {
        None
    }
}

// ---------------------------------------------------------------------------
// Codex
// ---------------------------------------------------------------------------

/// Reads Codex choices from `<codex_dir>/models_cache.json` and
/// `<codex_dir>/config.toml`.
pub fn read_codex(codex_dir: &Path, now: Time) -> Option<AgentChoices> {
    let cache = std::fs::read_to_string(codex_dir.join("models_cache.json")).ok()?;
    let config = std::fs::read_to_string(codex_dir.join("config.toml")).ok();
    parse_codex(&cache, config.as_deref(), now)
}

/// Parses Codex `models_cache.json` and optional `config.toml`.
pub fn parse_codex(cache_json: &str, config_toml: Option<&str>, now: Time) -> Option<AgentChoices> {
    let root: Value = serde_json::from_str(cache_json).ok()?;
    let entries = root.get("models")?.as_array()?;
    struct Row {
        order: usize,
        priority: i64,
        choice: ModelChoice,
        default_effort: Option<String>,
    }
    let mut rows = Vec::new();
    for (order, entry) in entries.iter().enumerate() {
        // Only visible models (`visibility == "list"` or absent).
        if let Some(vis) = entry.get("visibility").and_then(Value::as_str)
            && vis != "list"
        {
            continue;
        }
        let Some(slug) = entry
            .get("slug")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
        else {
            continue;
        };
        let label = entry
            .get("display_name")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .unwrap_or(slug)
            .to_owned();
        let mut efforts = Vec::new();
        if let Some(levels) = entry
            .get("supported_reasoning_levels")
            .and_then(Value::as_array)
        {
            for level in levels {
                let effort = level
                    .get("effort")
                    .and_then(Value::as_str)
                    .or_else(|| level.as_str())
                    .filter(|s| !s.is_empty());
                if let Some(effort) = effort
                    && !efforts.iter().any(|e| e == effort)
                {
                    efforts.push(effort.to_owned());
                }
            }
        }
        let default_effort = entry
            .get("default_reasoning_level")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned);
        let priority = entry
            .get("priority")
            .and_then(Value::as_i64)
            .unwrap_or(i64::MAX);
        rows.push(Row {
            order,
            priority,
            choice: ModelChoice {
                id: slug.to_owned(),
                label,
                efforts,
                more: false,
            },
            default_effort,
        });
    }
    if rows.is_empty() {
        return None;
    }
    // Match Codex's `/model` picker order: any `codex-auto-*` quick modes
    // first, then `priority` ascending, preserving cache file order on ties.
    rows.sort_by_key(|r| (codex_auto_rank(&r.choice.id), r.priority, r.order));
    let mut seen = HashSet::new();
    rows.retain(|r| seen.insert(r.choice.id.clone()));
    let (default_model, mut default_effort) =
        config_toml.map(parse_codex_config).unwrap_or((None, None));
    if default_effort.is_none()
        && let Some(ref model_id) = default_model
    {
        default_effort = rows
            .iter()
            .find(|r| r.choice.id == *model_id)
            .and_then(|r| r.default_effort.clone());
    }
    let models = rows.into_iter().map(|r| r.choice).collect();
    Some(AgentChoices {
        models,
        efforts: Vec::new(),
        default_model,
        default_effort,
        read: now,
    })
}

fn codex_auto_rank(slug: &str) -> u8 {
    match slug {
        "codex-auto-fast" => 0,
        "codex-auto-balanced" => 1,
        "codex-auto-thorough" => 2,
        _ => 3,
    }
}

/// Reads top-level `model` and `model_reasoning_effort` from Codex's
/// `config.toml` (stopping at the first `[table]` header).
pub fn parse_codex_config(toml: &str) -> (Option<String>, Option<String>) {
    let mut model = None;
    let mut effort = None;
    for raw in toml.lines() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if line.starts_with('[') {
            break;
        }
        let Some((key, value)) = line.split_once('=') else {
            continue;
        };
        let key = key.trim();
        if !matches!(key, "model" | "model_reasoning_effort") {
            continue;
        }
        let Some(parsed) = parse_toml_string(value.trim()) else {
            continue;
        };
        if parsed.is_empty() {
            continue;
        }
        match key {
            "model" => model = Some(parsed),
            "model_reasoning_effort" => effort = Some(parsed),
            _ => {}
        }
    }
    (model, effort)
}

/// Parses a single-line TOML basic (`"..."`) or literal (`'...'`) string value,
/// ignoring any trailing `# comment`.
fn parse_toml_string(value: &str) -> Option<String> {
    if let Some(rest) = value.strip_prefix('"') {
        let mut end = None;
        let mut escaped = false;
        for (i, ch) in rest.char_indices() {
            if escaped {
                escaped = false;
                continue;
            }
            if ch == '\\' {
                escaped = true;
            } else if ch == '"' {
                end = Some(i);
                break;
            }
        }
        let raw = &value[..=end? + 1];
        serde_json::from_str::<String>(raw).ok()
    } else if let Some(rest) = value.strip_prefix('\'') {
        let end = rest.find('\'')?;
        Some(rest[..end].to_owned())
    } else {
        None
    }
}

// ---------------------------------------------------------------------------
// Claude Code
// ---------------------------------------------------------------------------

fn read_claude(start: &super::Start, home: &Path, now: Time) -> Option<AgentChoices> {
    let config_dir = env_dir("CLAUDE_CONFIG_DIR").unwrap_or_else(|| home.join(".claude"));
    let catalog_dir = config_dir.join("cache").join("model-catalog");
    let json = newest_claude_catalog_json(&catalog_dir)?;
    let help = claude_catalog_needs_help_fallback(&json)
        .then(|| run_help(start))
        .flatten();
    parse_claude(&json, help.as_deref(), now)
}

/// Reads Claude Code choices from the newest `*-cc.json` file in `catalog_dir`
/// (ignoring `-ccd` and other files). Returns `None` when no valid `-cc`
/// catalog file exists.
pub fn read_claude_catalog(
    catalog_dir: &Path,
    help: Option<&str>,
    now: Time,
) -> Option<AgentChoices> {
    let json = newest_claude_catalog_json(catalog_dir)?;
    parse_claude(&json, help, now)
}

fn newest_claude_catalog_json(catalog_dir: &Path) -> Option<String> {
    struct Candidate {
        timestamp_ms: u64,
        modified: Option<SystemTime>,
        name: String,
        text: String,
    }
    let entries = std::fs::read_dir(catalog_dir).ok()?;
    let mut candidates = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(name) = entry.file_name().to_str().map(ToOwned::to_owned) else {
            continue;
        };
        if !name.ends_with("-cc.json") {
            continue;
        }
        let Ok(text) = std::fs::read_to_string(&path) else {
            continue;
        };
        let Ok(root) = serde_json::from_str::<Value>(&text) else {
            continue;
        };
        if !is_cc_catalog(&root) {
            continue;
        }
        let modified = entry.metadata().ok().and_then(|m| m.modified().ok());
        let modified_ms = modified
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis().min(u64::MAX as u128) as u64)
            .unwrap_or(0);
        let timestamp_ms = root
            .get("fetchedAt")
            .and_then(Value::as_u64)
            .unwrap_or(modified_ms);
        candidates.push(Candidate {
            timestamp_ms,
            modified,
            name,
            text,
        });
    }
    candidates.sort_by(|a, b| {
        b.timestamp_ms
            .cmp(&a.timestamp_ms)
            .then_with(|| b.modified.cmp(&a.modified))
            .then_with(|| b.name.cmp(&a.name))
    });
    candidates.into_iter().next().map(|c| c.text)
}

fn is_cc_catalog(root: &Value) -> bool {
    let Some(catalog) = root.get("catalog") else {
        return false;
    };
    if let Some(surface) = catalog.get("surface").and_then(Value::as_str)
        && surface != "cc"
    {
        return false;
    }
    if let Some(id) = catalog
        .get("config")
        .and_then(|c| c.get("id"))
        .and_then(Value::as_str)
        && id != "cc"
    {
        return false;
    }
    true
}

fn claude_catalog_needs_help_fallback(catalog_json: &str) -> bool {
    let Ok(root) = serde_json::from_str::<Value>(catalog_json) else {
        return false;
    };
    let Some(models) = root
        .get("catalog")
        .and_then(|c| c.get("config"))
        .and_then(|c| c.get("models"))
        .and_then(Value::as_array)
    else {
        return false;
    };
    models.iter().any(|entry| {
        let thinking = entry.get("thinking");
        let thinking_type = thinking.and_then(|t| t.get("type")).and_then(Value::as_str);
        if thinking_type == Some("none") {
            return false;
        }
        let has_opts = thinking
            .and_then(|t| t.get("effort_options"))
            .and_then(Value::as_array)
            .is_some_and(|arr| {
                arr.iter().any(|o| {
                    o.get("id")
                        .and_then(Value::as_str)
                        .is_some_and(|s| !s.is_empty())
                })
            });
        !has_opts
    })
}

/// Parses Claude Code choices from a `~/.claude/cache/model-catalog/*-cc.json`
/// catalog document, with optional `claude --help` text used only as the
/// fallback effort list when a catalog model has no `effort_options` (and does
/// not explicitly declare `thinking.type == "none"`).
pub fn parse_claude(catalog_json: &str, help: Option<&str>, now: Time) -> Option<AgentChoices> {
    let root: Value = serde_json::from_str(catalog_json).ok()?;
    if !is_cc_catalog(&root) {
        return None;
    }
    let catalog = root.get("catalog")?;
    let config = catalog.get("config")?;
    let entries = config.get("models")?.as_array()?;
    let help_efforts: Vec<String> = help
        .and_then(|h| help_option_text(h, "--effort"))
        .map(|desc| parse_help_choices(&desc))
        .unwrap_or_default();

    let mut models = Vec::new();
    let mut no_effort_ids = HashSet::new();
    for entry in entries {
        let Some(id) = entry
            .get("id")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
        else {
            continue;
        };
        if models.iter().any(|m: &ModelChoice| m.id == id) {
            continue;
        }
        let label = entry
            .get("name")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .unwrap_or(id)
            .to_owned();
        let more = entry.get("section").and_then(Value::as_str) == Some("overflow");

        let thinking = entry.get("thinking");
        let thinking_type = thinking.and_then(|t| t.get("type")).and_then(Value::as_str);
        let mut opt_efforts = Vec::new();
        if let Some(options) = thinking
            .and_then(|t| t.get("effort_options"))
            .and_then(Value::as_array)
        {
            for opt in options {
                if let Some(eid) = opt
                    .get("id")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                    && !opt_efforts.iter().any(|e| e == eid)
                {
                    opt_efforts.push(eid.to_owned());
                }
            }
        }
        let efforts = if !opt_efforts.is_empty() {
            opt_efforts
        } else if thinking_type == Some("none") {
            no_effort_ids.insert(id.to_owned());
            Vec::new()
        } else {
            help_efforts.clone()
        };

        models.push(ModelChoice {
            id: id.to_owned(),
            label,
            efforts,
            more,
        });
    }
    if models.is_empty() {
        return None;
    }

    let state = catalog.get("state");
    let raw_model = state
        .and_then(|s| s.get("model"))
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty());
    let default_model = raw_model.map(|raw| {
        if models.iter().any(|m| m.id == raw) {
            raw.to_owned()
        } else if let Some(target) = config
            .get("provider_alias_targets")
            .and_then(|t| t.get(raw))
            .and_then(|a| a.get("default"))
            .and_then(Value::as_str)
            .filter(|t| models.iter().any(|m| m.id == *t))
        {
            target.to_owned()
        } else {
            raw.to_owned()
        }
    });

    let default_effort = if default_model
        .as_deref()
        .is_some_and(|m| no_effort_ids.contains(m))
    {
        None
    } else {
        claude_state_effort(state, default_model.as_deref(), raw_model)
    };

    Some(AgentChoices {
        models,
        efforts: Vec::new(),
        default_model,
        default_effort,
        read: now,
    })
}

fn claude_state_effort(
    state: Option<&Value>,
    default_model: Option<&str>,
    raw_model: Option<&str>,
) -> Option<String> {
    let state = state?;
    if let Some(by_model) = state.get("thinking_by_model").and_then(Value::as_array)
        && let Some(entry) = by_model.iter().find(|entry| {
            let Some(id) = entry.get("id").and_then(Value::as_str) else {
                return false;
            };
            default_model == Some(id) || raw_model == Some(id)
        })
    {
        let thinking = entry.get("thinking");
        if thinking.and_then(|t| t.get("type")).and_then(Value::as_str) == Some("none") {
            return None;
        }
        if let Some(effort) = thinking
            .and_then(|t| t.get("effort"))
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
        {
            return Some(effort.to_owned());
        }
    }
    let thinking = state.get("thinking")?;
    if thinking.get("type").and_then(Value::as_str) == Some("none") {
        return None;
    }
    thinking
        .get("effort")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
}

// ---------------------------------------------------------------------------
// Antigravity (agy)
// ---------------------------------------------------------------------------

fn read_agy(start: &super::Start, home: &Path, now: Time) -> Option<AgentChoices> {
    read_agy_with_efforts(start, home, now).0
}

fn read_agy_with_efforts(
    start: &super::Start,
    home: &Path,
    now: Time,
) -> (Option<AgentChoices>, Vec<String>) {
    let help = run_help(start);
    let help_efforts: Vec<String> = help
        .as_deref()
        .and_then(|h| help_option_text(h, "--effort"))
        .map(|desc| parse_help_choices(&desc))
        .unwrap_or_default();
    let Some(models_out) = run_stdout(start, &["models"]) else {
        return (None, help_efforts);
    };
    let settings = std::fs::read_to_string(
        home.join(".gemini")
            .join("antigravity-cli")
            .join("settings.json"),
    )
    .ok();
    (
        parse_agy(&models_out, help.as_deref(), settings.as_deref(), now),
        help_efforts,
    )
}

/// Parses Antigravity choices from `agy models`, `agy --help`, and
/// `~/.gemini/antigravity-cli/settings.json`.
pub fn parse_agy(
    models_out: &str,
    help: Option<&str>,
    settings_json: Option<&str>,
    now: Time,
) -> Option<AgentChoices> {
    let help_efforts: Vec<String> = help
        .and_then(|h| help_option_text(h, "--effort"))
        .map(|desc| parse_help_choices(&desc))
        .unwrap_or_default();

    // Check longest effort suffix first so e.g. `-xhigh` is never confused.
    let mut suffixes: Vec<&str> = help_efforts.iter().map(String::as_str).collect();
    suffixes.sort_by_key(|a| std::cmp::Reverse(a.len()));

    let mut models: Vec<ModelChoice> = Vec::new();
    // Raw (raw_id, raw_label) -> (grouped base_id, optional effort)
    let mut raw_map: Vec<(String, String, String, Option<String>)> = Vec::new();
    let mut any_grouped = false;

    for raw_line in models_out.lines() {
        // Strip any carriage-return spinner prefix that might precede the line.
        let clean = raw_line.rsplit('\r').next().unwrap_or(raw_line);
        let Some((id, label)) = split_agy_row(clean) else {
            continue;
        };
        let (id, label) = (id.trim(), label.trim());
        if id.is_empty()
            || label.is_empty()
            || id.chars().any(|c| c.is_whitespace() || c.is_control())
        {
            continue;
        }
        let matched = suffixes.iter().find_map(|&eff| {
            let base = id.strip_suffix(eff)?.strip_suffix('-')?;
            (!base.is_empty()).then_some((base, eff))
        });
        if let Some((base_id, eff)) = matched {
            any_grouped = true;
            let base_label = strip_effort_paren(label, eff);
            if let Some(existing) = models.iter_mut().find(|m| m.id == base_id) {
                if !existing.efforts.iter().any(|e| e == eff) {
                    existing.efforts.push(eff.to_owned());
                }
            } else {
                models.push(ModelChoice {
                    id: base_id.to_owned(),
                    label: base_label.to_owned(),
                    efforts: vec![eff.to_owned()],
                    more: false,
                });
            }
            raw_map.push((
                id.to_owned(),
                label.to_owned(),
                base_id.to_owned(),
                Some(eff.to_owned()),
            ));
        } else {
            if !models.iter().any(|m| m.id == id) {
                models.push(ModelChoice {
                    id: id.to_owned(),
                    label: label.to_owned(),
                    efforts: Vec::new(),
                    more: false,
                });
            }
            raw_map.push((id.to_owned(), label.to_owned(), id.to_owned(), None));
        }
    }

    if models.is_empty() {
        return None;
    }

    // Order each grouped model's efforts by the canonical order in `agy --help`.
    for model in &mut models {
        if !model.efforts.is_empty() {
            model.efforts.sort_by_key(|e| {
                help_efforts
                    .iter()
                    .position(|h| h == e)
                    .unwrap_or(usize::MAX)
            });
        }
    }

    // When `agy models` encodes effort into ids (like `gemini-4-neon-xhigh`),
    // ungrouped models (such as `Orchestrator (Neon)`) have no effort variants
    // and must not inherit agent-wide efforts. Only expose agent-wide efforts
    // when no model uses id endings.
    let efforts = if any_grouped {
        Vec::new()
    } else {
        help_efforts
    };

    let (default_model, default_effort) = settings_json
        .map(|s| map_agy_default(s, &raw_map, &models))
        .unwrap_or((None, None));

    Some(AgentChoices {
        models,
        efforts,
        default_model,
        default_effort,
        read: now,
    })
}

/// Splits an `agy models` output row into `(id, label)`. Piped `agy models`
/// separates columns with `\t`; interactive terminals pad with 2+ spaces.
fn split_agy_row(line: &str) -> Option<(&str, &str)> {
    if let Some(pair) = line.split_once('\t') {
        return Some(pair);
    }
    let trimmed = line.trim();
    let (id, rest) = trimmed.split_once("  ")?;
    let label = rest.trim_start();
    (!id.is_empty() && !label.is_empty()).then_some((id, label))
}

/// Strips a trailing ` (XHigh)` / `(High)` suffix from a display label when it
/// matches `effort` case-insensitively.
fn strip_effort_paren<'a>(label: &'a str, effort: &str) -> &'a str {
    if let Some(before) = label.strip_suffix(')')
        && let Some((head, tail)) = before.rsplit_once('(')
    {
        let tail = tail.trim();
        let matches = tail.eq_ignore_ascii_case(effort)
            || (effort.eq_ignore_ascii_case("xhigh")
                && (tail.eq_ignore_ascii_case("extra high")
                    || tail.eq_ignore_ascii_case("x-high")));
        if matches {
            let trimmed = head.trim_end();
            if !trimmed.is_empty() {
                return trimmed;
            }
        }
    }
    label
}

fn map_agy_default(
    settings_json: &str,
    raw_map: &[(String, String, String, Option<String>)],
    models: &[ModelChoice],
) -> (Option<String>, Option<String>) {
    let Ok(root) = serde_json::from_str::<Value>(settings_json) else {
        return (None, None);
    };
    let settings_effort = root
        .get("effort")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned);
    let Some(saved) = root
        .get("model")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    else {
        return (None, settings_effort);
    };
    // Exact match against raw label or raw id first, then case-insensitive.
    if let Some((_, _, base_id, eff)) = raw_map
        .iter()
        .find(|(raw_id, raw_label, _, _)| raw_label == saved || raw_id == saved)
        .or_else(|| {
            raw_map.iter().find(|(raw_id, raw_label, _, _)| {
                raw_label.eq_ignore_ascii_case(saved) || raw_id.eq_ignore_ascii_case(saved)
            })
        })
    {
        return (Some(base_id.clone()), eff.clone().or(settings_effort));
    }
    // Fallback: matches a grouped model's base id or base label.
    if let Some(model) = models
        .iter()
        .find(|m| m.id == saved || m.label == saved)
        .or_else(|| {
            models
                .iter()
                .find(|m| m.id.eq_ignore_ascii_case(saved) || m.label.eq_ignore_ascii_case(saved))
        })
    {
        return (Some(model.id.clone()), settings_effort);
    }
    (None, settings_effort)
}

// ---------------------------------------------------------------------------
// OpenCode
// ---------------------------------------------------------------------------

fn read_opencode(start: &super::Start, home: &Path, now: Time) -> Option<AgentChoices> {
    let models_out = run_stdout(start, &["models", "--standalone"])?;
    let config_dir = env_dir("OPENCODE_CONFIG_DIR").unwrap_or_else(|| {
        env_dir("XDG_CONFIG_HOME")
            .unwrap_or_else(|| home.join(".config"))
            .join("opencode")
    });
    let config_model = env_dir("OPENCODE_CONFIG")
        .and_then(|p| read_opencode_config_file(&p))
        .or_else(|| read_opencode_config_file(&config_dir.join("opencode.json")))
        .or_else(|| read_opencode_config_file(&config_dir.join("opencode.jsonc")));
    let state_path = env_dir("XDG_STATE_HOME")
        .unwrap_or_else(|| home.join(".local").join("state"))
        .join("opencode")
        .join("model.json");
    let state_json = std::fs::read_to_string(state_path).ok();
    parse_opencode(
        &models_out,
        config_model.as_deref(),
        state_json.as_deref(),
        now,
    )
}

fn read_opencode_config_file(path: &Path) -> Option<String> {
    let text = std::fs::read_to_string(path).ok()?;
    let jsonc = path.extension().is_some_and(|e| e == "jsonc");
    parse_opencode_config_model(&text, jsonc)
}

/// Extracts `"model"` from OpenCode's `opencode.json` or `opencode.jsonc`.
pub fn parse_opencode_config_model(text: &str, jsonc: bool) -> Option<String> {
    let root = crate::config_text::Document::new(Some(text), jsonc)
        .value()
        .ok()?;
    match root.get("model")? {
        Value::String(s) if !s.is_empty() => Some(s.clone()),
        Value::Object(obj) => {
            let provider = obj.get("providerID")?.as_str().filter(|s| !s.is_empty())?;
            let model = obj.get("model")?.as_str().filter(|s| !s.is_empty())?;
            Some(format!("{provider}/{model}"))
        }
        _ => None,
    }
}

/// Parses OpenCode choices from `opencode models --standalone`, optional
/// default model from `opencode.json`, and optional `model.json` state.
pub fn parse_opencode(
    models_out: &str,
    config_model: Option<&str>,
    state_json: Option<&str>,
    now: Time,
) -> Option<AgentChoices> {
    let mut models: Vec<ModelChoice> = Vec::new();
    for raw in models_out.lines() {
        let id = raw.trim();
        let Some((provider, rest)) = id.split_once('/') else {
            continue;
        };
        if provider.is_empty()
            || rest.is_empty()
            || id.starts_with('-')
            || id.chars().any(|c| c.is_whitespace() || c.is_control())
        {
            continue;
        }
        if !models.iter().any(|m| m.id == id) {
            models.push(ModelChoice {
                id: id.to_owned(),
                label: id.to_owned(),
                efforts: Vec::new(),
                more: false,
            });
        }
    }
    if models.is_empty() {
        return None;
    }
    let has = |id: &str| models.iter().any(|m| m.id == id);
    let recent = state_json.map(parse_opencode_recent).unwrap_or_default();
    // Mirrors OpenCode's TUI precedence: config model if available, else first
    // available recent model from model.json, else config model if set.
    let default_model = config_model
        .filter(|m| has(m))
        .map(ToOwned::to_owned)
        .or_else(|| recent.into_iter().find(|m| has(m)))
        .or_else(|| config_model.map(ToOwned::to_owned));
    Some(AgentChoices {
        models,
        efforts: Vec::new(),
        default_model,
        default_effort: None,
        read: now,
    })
}

fn parse_opencode_recent(json: &str) -> Vec<String> {
    let Ok(root) = serde_json::from_str::<Value>(json) else {
        return Vec::new();
    };
    let Some(items) = root.get("recent").and_then(Value::as_array) else {
        return Vec::new();
    };
    items
        .iter()
        .filter_map(|item| {
            let p = item.get("providerID")?.as_str().filter(|s| !s.is_empty())?;
            let m = item.get("modelID")?.as_str().filter(|s| !s.is_empty())?;
            Some(format!("{p}/{m}"))
        })
        .collect()
}

// ---------------------------------------------------------------------------
// Pi
// ---------------------------------------------------------------------------

fn read_pi(start: &super::Start, home: &Path, now: Time) -> Option<AgentChoices> {
    let list_out = run_stdout(start, &["--offline", "--list-models"])?;
    // If signed out or no models, don't bother running `--help`.
    if !pi_has_models(&list_out) {
        return None;
    }
    let help = run_help(start);
    let agent_dir =
        env_dir("PI_CODING_AGENT_DIR").unwrap_or_else(|| home.join(".pi").join("agent"));
    let settings = std::fs::read_to_string(agent_dir.join("settings.json")).ok();
    parse_pi(&list_out, help.as_deref(), settings.as_deref(), now)
}

fn pi_has_models(list_out: &str) -> bool {
    let mut rows = list_out
        .lines()
        .skip_while(|l| !l.trim_start().starts_with("provider "));
    let Some(header) = rows.next() else {
        return false;
    };
    let cols: Vec<&str> = header.split_whitespace().collect();
    if cols.get(0..2) != Some(&["provider", "model"]) {
        return false;
    }
    rows.any(|row| row.split_whitespace().count() >= 2)
}

/// Parses Pi choices from `pi --offline --list-models`, `pi --help`, and
/// optional `~/.pi/agent/settings.json`.
pub fn parse_pi(
    list_out: &str,
    help: Option<&str>,
    settings_json: Option<&str>,
    now: Time,
) -> Option<AgentChoices> {
    let mut lines = list_out
        .lines()
        .skip_while(|l| !l.trim_start().starts_with("provider "));
    let header = lines.next()?;
    let header_cols: Vec<&str> = header.split_whitespace().collect();
    if header_cols.get(0..2) != Some(&["provider", "model"]) {
        return None;
    }
    let thinking_col = header_cols.iter().position(|&c| c == "thinking");
    let help_efforts: Vec<String> = help
        .and_then(|h| help_option_text(h, "--thinking"))
        .map(|desc| parse_help_choices(&desc))
        .unwrap_or_default();

    let mut models: Vec<ModelChoice> = Vec::new();
    for raw in lines {
        let cols: Vec<&str> = raw.split_whitespace().collect();
        let (Some(&provider), Some(&model)) = (cols.first(), cols.get(1)) else {
            continue;
        };
        let id = format!("{provider}/{model}");
        if models.iter().any(|m| m.id == id) {
            continue;
        }
        let model_efforts = match thinking_col {
            Some(idx) => {
                let supports = cols.get(idx).is_some_and(|v| {
                    v.eq_ignore_ascii_case("yes") || v.eq_ignore_ascii_case("true")
                });
                if supports {
                    help_efforts.clone()
                } else {
                    Vec::new()
                }
            }
            None => Vec::new(),
        };
        models.push(ModelChoice {
            label: id.clone(),
            id,
            efforts: model_efforts,
            more: false,
        });
    }
    if models.is_empty() {
        return None;
    }
    let efforts = if thinking_col.is_some() {
        Vec::new()
    } else {
        help_efforts
    };
    let (default_model, default_effort) =
        settings_json.map(parse_pi_settings).unwrap_or((None, None));
    Some(AgentChoices {
        models,
        efforts,
        default_model,
        default_effort,
        read: now,
    })
}

fn parse_pi_settings(json: &str) -> (Option<String>, Option<String>) {
    let Ok(root) = serde_json::from_str::<Value>(json) else {
        return (None, None);
    };
    let str_key = |key: &str| {
        root.get(key)
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned)
    };
    let model = str_key("defaultModel").map(|m| {
        if m.contains('/') {
            m
        } else if let Some(p) = str_key("defaultProvider") {
            format!("{p}/{m}")
        } else {
            m
        }
    });
    let effort = str_key("defaultThinkingLevel");
    (model, effort)
}

// ---------------------------------------------------------------------------
// `--help` text parsing helpers
// ---------------------------------------------------------------------------

/// Extracts the option line (starting at `flag`) plus indented continuation
/// lines from CLI `--help` output.
fn help_option_text(help: &str, flag: &str) -> Option<String> {
    let lines: Vec<&str> = help.lines().collect();
    for (idx, &line) in lines.iter().enumerate() {
        let indent = line.len() - line.trim_start_matches([' ', '\t']).len();
        let trimmed = line[indent..].trim_end();
        if !option_line_defines(trimmed, flag) {
            continue;
        }
        let mut out = trimmed.to_owned();
        for &next in &lines[idx + 1..] {
            let next_trimmed = next.trim();
            if next_trimmed.is_empty() {
                break;
            }
            let next_indent = next.len() - next.trim_start_matches([' ', '\t']).len();
            if next_indent <= indent || next_trimmed.starts_with('-') {
                break;
            }
            out.push(' ');
            out.push_str(next_trimmed);
        }
        return Some(out);
    }
    None
}

/// True when a trimmed option line defines `flag` (e.g. `--effort <level> ...`
/// or `-t, --thinking <level> ...`), without matching `--effort-foo`.
fn option_line_defines(trimmed: &str, flag: &str) -> bool {
    // Only inspect the option header before the first two-space column gap.
    let head = trimmed.split("  ").next().unwrap_or(trimmed);
    head.split(|c: char| c.is_whitespace() || c == ',' || c == '=' || c == '<' || c == '[')
        .any(|tok| tok == flag)
}

/// Extracts a list of effort/thinking values from a `--help` option block,
/// supporting:
/// - `<off|minimal|low|medium|high|xhigh>`
/// - `(low, medium, high, xhigh, max)` or `(none|low|medium|high|xhigh|max)`
/// - `: off, minimal, low, medium, high, xhigh`
fn parse_help_choices(option_text: &str) -> Vec<String> {
    // 1. Angle-bracket pipe list right on the flag placeholder: `<a|b|c>`.
    let mut rest = option_text;
    while let Some(open) = rest.find('<') {
        let after = &rest[open + 1..];
        let Some(close) = after.find('>') else {
            break;
        };
        let inner = &after[..close];
        if inner.contains('|') {
            let parsed = split_choice_list(inner);
            if parsed.len() >= 2 {
                return parsed;
            }
        }
        rest = &after[close + 1..];
    }

    // 2. Parenthesized list: `(low, medium, high, xhigh, max)` or `(none|low|...)`.
    let mut rest = option_text;
    while let Some(open) = rest.find('(') {
        let after = &rest[open + 1..];
        let Some(close) = after.find(')') else {
            break;
        };
        let mut inner = after[..close].trim();
        for prefix in ["choices:", "valid:", "values:", "e.g.", "e.g.:"] {
            if let Some(stripped) = inner.strip_prefix(prefix) {
                inner = stripped.trim();
            }
        }
        let parsed = split_choice_list(inner);
        if parsed.len() >= 2 {
            return parsed;
        }
        rest = &after[close + 1..];
    }

    // 3. Colon-introduced list: `Set thinking level: off, minimal, low, ...`
    if let Some((_, after)) = option_text.split_once(':') {
        let segment = after.split(['.', '(', ';']).next().unwrap_or(after).trim();
        let parsed = split_choice_list(segment);
        if parsed.len() >= 2 {
            return parsed;
        }
    }

    Vec::new()
}

fn split_choice_list(list: &str) -> Vec<String> {
    let sep: &[char] = if list.contains('|') {
        &['|']
    } else if list.contains(',') {
        &[',']
    } else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for raw in list.split(sep) {
        let mut tok = raw.trim();
        if let Some(after) = tok.strip_prefix("or ") {
            tok = after.trim();
        }
        tok = tok.trim_matches(|c| matches!(c, '\'' | '"' | '`'));
        if !is_choice_token(tok) {
            return Vec::new();
        }
        if !out.iter().any(|t| t == tok) {
            out.push(tok.to_owned());
        }
    }
    out
}

fn is_choice_token(tok: &str) -> bool {
    !tok.is_empty()
        && tok.len() <= 64
        && !tok.starts_with('-')
        && tok
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn t(ms: u64) -> Time {
        Time::new(ms).unwrap()
    }

    #[test]
    fn parses_codex_models_cache_and_config() {
        let cache = r#"{
            "models": [
                {
                    "slug": "gpt-6.2-astra",
                    "display_name": "GPT-6.2-Astra",
                    "default_reasoning_level": "low",
                    "supported_reasoning_levels": [
                        {"effort": "low", "description": "fast"},
                        {"effort": "medium", "description": "balanced"},
                        {"effort": "high", "description": "deep"}
                    ],
                    "visibility": "list",
                    "priority": 2
                },
                {
                    "slug": "gpt-reserve",
                    "display_name": "GPT-Reserve",
                    "visibility": "hide",
                    "priority": 0,
                    "supported_reasoning_levels": [{"effort": "medium"}]
                },
                {
                    "slug": "gpt-6.2-sol",
                    "display_name": "GPT-6.2-Sol",
                    "default_reasoning_level": "low",
                    "supported_reasoning_levels": [
                        {"effort": "low"},
                        {"effort": "medium"},
                        {"effort": "high"},
                        {"effort": "xhigh"},
                        {"effort": "max"},
                        {"effort": "ultra"}
                    ],
                    "visibility": "list",
                    "priority": 1
                }
            ]
        }"#;
        let config = r#"
# Top-level defaults
model = "gpt-6.2-sol" # inline comment
model_reasoning_effort = 'high'

[projects."/work"]
model = "ignored-in-section"
"#;
        let choices = parse_codex(cache, Some(config), t(100)).unwrap();
        assert_eq!(choices.models.len(), 2);
        assert_eq!(choices.models[0].id, "gpt-6.2-sol");
        assert_eq!(choices.models[0].label, "GPT-6.2-Sol");
        assert_eq!(
            choices.models[0].efforts,
            ["low", "medium", "high", "xhigh", "max", "ultra"]
        );
        assert_eq!(choices.models[1].id, "gpt-6.2-astra");
        assert!(choices.efforts.is_empty());
        assert_eq!(choices.default_model.as_deref(), Some("gpt-6.2-sol"));
        assert_eq!(choices.default_effort.as_deref(), Some("high"));
        assert_eq!(choices.read, t(100));

        // Falls back to the default model's default_reasoning_level when config omits effort.
        let model_only = r#"model = "gpt-6.2-sol""#;
        let choices = parse_codex(cache, Some(model_only), t(200)).unwrap();
        assert_eq!(choices.default_effort.as_deref(), Some("low"));

        // All hidden -> None.
        let hidden = r#"{"models":[{"slug":"x","visibility":"hide"}]}"#;
        assert!(parse_codex(hidden, None, t(300)).is_none());

        // Codex `/model` picker pins codex-auto-* quick modes before priority order and keeps display_name.
        let auto = r#"{
            "models": [
                {"slug": "gpt-6.1-terra", "display_name": "GPT-6.1 Terra", "visibility": "list", "priority": 3},
                {"slug": "codex-auto-thorough", "display_name": "Thorough", "visibility": "list", "priority": 99},
                {"slug": "gpt-6.2-sol", "display_name": "GPT-6.2-Sol", "visibility": "list", "priority": 1},
                {"slug": "codex-auto-fast", "display_name": "Fast", "visibility": "list", "priority": 100}
            ]
        }"#;
        let ordered = parse_codex(auto, None, t(400)).unwrap();
        let pairs: Vec<(&str, &str)> = ordered
            .models
            .iter()
            .map(|m| (m.id.as_str(), m.label.as_str()))
            .collect();
        assert_eq!(
            pairs,
            [
                ("codex-auto-fast", "Fast"),
                ("codex-auto-thorough", "Thorough"),
                ("gpt-6.2-sol", "GPT-6.2-Sol"),
                ("gpt-6.1-terra", "GPT-6.1 Terra"),
            ]
        );
    }

    #[test]
    fn parses_claude_model_catalog_with_overflow_efforts_and_state() {
        let catalog = r#"{
            "version": 2,
            "fetchedAt": 1796834220075,
            "catalog": {
                "surface": "cc",
                "config": {
                    "id": "cc",
                    "models": [
                        {
                            "id": "claude-opus-5-5",
                            "name": "Opus 5.5",
                            "short_name": "Opus",
                            "section": "main",
                            "thinking": {
                                "type": "effort",
                                "effort_options": [
                                    {"id": "low", "name": "Low"},
                                    {"id": "medium", "name": "Medium", "badge": {"message": "Recommended"}},
                                    {"id": "high", "name": "High"},
                                    {"id": "xhigh", "name": "Extra"},
                                    {"id": "max", "name": "Max"}
                                ]
                            }
                        },
                        {
                            "id": "claude-haiku-4-5-20251001",
                            "name": "Haiku 4.5",
                            "section": "overflow",
                            "thinking": {"type": "none"}
                        },
                        {
                            "id": "claude-opus-4-6",
                            "name": "Opus 4.6",
                            "section": "overflow",
                            "thinking": {
                                "type": "effort",
                                "effort_options": [
                                    {"id": "low", "name": "Low"},
                                    {"id": "high", "name": "High"},
                                    {"id": "max", "name": "Max"}
                                ]
                            }
                        },
                        {
                            "id": "claude-mythos-5-2",
                            "name": "Mythos 5.2",
                            "section": "overflow"
                        }
                    ]
                },
                "state": {
                    "model": "claude-mythos-5-2",
                    "selection_source": "user_setting",
                    "thinking": {"type": "effort", "effort": "medium"},
                    "thinking_by_model": [
                        {"id": "claude-opus-5-5", "thinking": {"effort": "xhigh"}},
                        {"id": "claude-mythos-5-2", "thinking": {"effort": "high"}}
                    ]
                }
            }
        }"#;
        let help = "Options:\n  --effort <level>  Effort level (low, medium, high, xhigh, max)\n";
        let choices = parse_claude(catalog, Some(help), t(500)).unwrap();
        let ids: Vec<&str> = choices.models.iter().map(|m| m.id.as_str()).collect();
        let labels: Vec<&str> = choices.models.iter().map(|m| m.label.as_str()).collect();
        let more: Vec<bool> = choices.models.iter().map(|m| m.more).collect();
        assert_eq!(
            ids,
            [
                "claude-opus-5-5",
                "claude-haiku-4-5-20251001",
                "claude-opus-4-6",
                "claude-mythos-5-2",
            ]
        );
        assert_eq!(labels, ["Opus 5.5", "Haiku 4.5", "Opus 4.6", "Mythos 5.2"]);
        assert_eq!(more, [false, true, true, true]);
        assert_eq!(
            choices.models[0].efforts,
            ["low", "medium", "high", "xhigh", "max"]
        );
        assert!(choices.models[1].efforts.is_empty());
        assert_eq!(choices.models[2].efforts, ["low", "high", "max"]);
        // Model without effort_options falls back to `--effort` values from help.
        assert_eq!(
            choices.models[3].efforts,
            ["low", "medium", "high", "xhigh", "max"]
        );
        assert!(choices.efforts.is_empty());
        assert_eq!(choices.default_model.as_deref(), Some("claude-mythos-5-2"));
        // thinking_by_model wins over state.thinking.effort.
        assert_eq!(choices.default_effort.as_deref(), Some("high"));

        // Falls back to state.thinking.effort when thinking_by_model has no entry for state.model.
        let fallback_state = r#"{
            "catalog": {
                "config": {"id": "cc", "models": [{"id": "claude-opus-5-5", "name": "Opus 5.5"}]},
                "state": {"model": "claude-opus-5-5", "thinking": {"effort": "medium"}}
            }
        }"#;
        let c = parse_claude(fallback_state, Some(help), t(501)).unwrap();
        assert_eq!(c.default_model.as_deref(), Some("claude-opus-5-5"));
        assert_eq!(c.default_effort.as_deref(), Some("medium"));

        // Non-cc surface is rejected.
        let ccd = r#"{"catalog": {"surface": "ccd", "config": {"id": "ccd", "models": [{"id": "x", "name": "X"}]}}}"#;
        assert!(parse_claude(ccd, None, t(502)).is_none());
    }

    #[test]
    fn parses_agy_models_groups_efforts_and_maps_label_default() {
        let models = "\
\rFetching...\rgemini-4-neon-high\tGemini 4 Neon (High)
gemini-4-neon-xhigh\tGemini 4 Neon (XHigh)
gemini-4-neon-medium\tGemini 4 Neon (Medium)
gemini-4-neon-low\tGemini 4 Neon (Low)
gemini-4-carbon-medium\tGemini 4 Carbon (Medium)
gemini-4-carbon-high\tGemini 4 Carbon (High)
gemini-4-carbon-low\tGemini 4 Carbon (Low)
gemini-pro-orchestrator-neon\tOrchestrator (Neon)
gemini-pro-orchestrator\tOrchestrator (Carbon)
";
        let help = "Usage of agy:\n  --effort  Reasoning effort for the current CLI session (none|low|medium|high|xhigh|max)\n";
        let settings = r#"{"model": "Gemini 4 Neon (XHigh)"}"#;
        let choices = parse_agy(models, Some(help), Some(settings), t(600)).unwrap();
        assert_eq!(choices.models.len(), 4);
        assert_eq!(choices.models[0].id, "gemini-4-neon");
        assert_eq!(choices.models[0].label, "Gemini 4 Neon");
        assert_eq!(
            choices.models[0].efforts,
            ["low", "medium", "high", "xhigh"]
        );
        assert_eq!(choices.models[1].id, "gemini-4-carbon");
        assert_eq!(choices.models[1].efforts, ["low", "medium", "high"]);
        assert_eq!(choices.models[2].id, "gemini-pro-orchestrator-neon");
        assert_eq!(choices.models[2].label, "Orchestrator (Neon)");
        assert!(choices.models[2].efforts.is_empty());
        assert_eq!(choices.models[3].id, "gemini-pro-orchestrator");
        assert!(choices.models[3].efforts.is_empty());
        assert!(choices.efforts.is_empty());
        assert_eq!(choices.default_model.as_deref(), Some("gemini-4-neon"));
        assert_eq!(choices.default_effort.as_deref(), Some("xhigh"));

        // Space-padded TTY columns parse identically to piped TSV.
        let spaced = "gemini-4-neon-xhigh   Gemini 4 Neon (Extra High)\ngemini-pro-orchestrator-argon  Orchestrator (Argon)\n";
        let tty = parse_agy(spaced, Some(help), None, t(601)).unwrap();
        assert_eq!(tty.models.len(), 2);
        assert_eq!(tty.models[0].id, "gemini-4-neon");
        assert_eq!(tty.models[0].label, "Gemini 4 Neon");
        assert_eq!(tty.models[0].efforts, ["xhigh"]);
        assert_eq!(tty.models[1].label, "Orchestrator (Argon)");
    }

    #[test]
    fn parses_opencode_models_and_default_precedence() {
        let models = "iu/gpt-4o\niu/gdpr.deepseek-ai/DeepSeek-V3.2\nopencode/muse-ember-1.1-free\n";
        let state = r#"{"recent":[{"providerID":"opencode","modelID":"muse-ember-1.1-free"}]}"#;
        // Configured model present in catalog wins.
        let c = parse_opencode(models, Some("iu/gpt-4o"), Some(state), t(700)).unwrap();
        assert_eq!(c.models.len(), 3);
        assert!(c.efforts.is_empty());
        assert_eq!(c.default_model.as_deref(), Some("iu/gpt-4o"));
        assert_eq!(c.default_effort, None);
        // Configured model absent from catalog falls back to first available recent.
        let c = parse_opencode(models, Some("opencode/retired"), Some(state), t(700)).unwrap();
        assert_eq!(
            c.default_model.as_deref(),
            Some("opencode/muse-ember-1.1-free")
        );
        // Empty catalog -> None.
        assert!(parse_opencode("", None, None, t(700)).is_none());
    }

    #[test]
    fn parses_pi_models_and_help_and_returns_none_when_signed_out() {
        let list = "\
provider  model            context  max-out  thinking  images
deepseek  deepseek-flash   1M       384K     yes       yes
openai    gpt-plain        128K     16K      no        yes
";
        let help = "Options:\n  --thinking <level>  Set thinking level: off, minimal, low, medium, high, xhigh\n";
        let settings = r#"{"defaultProvider":"deepseek","defaultModel":"deepseek-flash","defaultThinkingLevel":"high"}"#;
        let c = parse_pi(list, Some(help), Some(settings), t(800)).unwrap();
        assert_eq!(c.models.len(), 2);
        assert_eq!(c.models[0].id, "deepseek/deepseek-flash");
        assert_eq!(
            c.models[0].efforts,
            ["off", "minimal", "low", "medium", "high", "xhigh"]
        );
        assert_eq!(c.models[1].id, "openai/gpt-plain");
        assert!(c.models[1].efforts.is_empty());
        assert!(c.efforts.is_empty());
        assert_eq!(c.default_model.as_deref(), Some("deepseek/deepseek-flash"));
        assert_eq!(c.default_effort.as_deref(), Some("high"));

        // Signed out -> None.
        let none = "No models available. Use /login to log into a provider.\n";
        assert!(parse_pi(none, Some(help), None, t(800)).is_none());
    }

    #[test]
    fn validates_effort_against_model_and_agent_choices() {
        let codex = super::super::find("codex").unwrap();
        let claude = super::super::find("claude").unwrap();
        let opencode = super::super::find("opencode").unwrap();

        let codex_choices = AgentChoices {
            models: vec![
                ModelChoice {
                    id: "gpt-6-luna".into(),
                    label: "GPT-6-Luna".into(),
                    efforts: vec!["low".into(), "medium".into(), "high".into()],
                    more: false,
                },
                ModelChoice {
                    id: "gpt-6.2-sol".into(),
                    label: "GPT-6.2-Sol".into(),
                    efforts: vec!["low".into(), "high".into(), "ultra".into()],
                    more: false,
                },
            ],
            efforts: Vec::new(),
            default_model: Some("gpt-6-luna".into()),
            default_effort: Some("high".into()),
            read: t(1),
        };
        assert!(validate_effort(codex, Some(&codex_choices), Some("gpt-6.2-sol"), "ultra").is_ok());
        let err =
            validate_effort(codex, Some(&codex_choices), Some("gpt-6-luna"), "ultra").unwrap_err();
        assert!(err.contains("ultra") && err.contains("GPT-6-Luna"), "{err}");
        // Default model applies when model is None.
        assert!(validate_effort(codex, Some(&codex_choices), None, "ultra").is_err());
        assert!(validate_effort(codex, Some(&codex_choices), None, "medium").is_ok());

        // Agent-wide efforts apply when a model has no own efforts.
        let claude_choices = AgentChoices {
            models: vec![ModelChoice {
                id: "opus".into(),
                label: "opus".into(),
                efforts: Vec::new(),
                more: false,
            }],
            efforts: vec!["low".into(), "high".into(), "max".into()],
            default_model: Some("opus".into()),
            default_effort: Some("high".into()),
            read: t(1),
        };
        assert!(validate_effort(claude, Some(&claude_choices), Some("opus"), "max").is_ok());
        assert!(validate_effort(claude, Some(&claude_choices), Some("opus"), "ultra").is_err());

        // OpenCode never offers effort, even when choices are unknown.
        let err = validate_effort(opencode, None, Some("iu/gpt-4o"), "high").unwrap_err();
        assert!(err.contains("OpenCode") && err.contains("effort"), "{err}");
    }

    #[test]
    fn parses_opencode_jsonc_and_object_model() {
        let jsonc = "{\n  // comment\n  \"model\": \"iu/gpt-4o\",\n}\n";
        assert_eq!(
            parse_opencode_config_model(jsonc, true).as_deref(),
            Some("iu/gpt-4o")
        );
        let obj = r#"{"model":{"providerID":"opencode","model":"big-pickle"}}"#;
        assert_eq!(
            parse_opencode_config_model(obj, false).as_deref(),
            Some("opencode/big-pickle")
        );
    }

    #[cfg(unix)]
    #[test]
    fn a_slow_command_times_out_cleanly() {
        let start = super::super::Start {
            program: "/bin/sh".into(),
            head: vec![],
            theirs: false,
        };
        let err = super::super::checks::output_with_limit(
            &start,
            &["-c", "sleep 5"],
            Duration::from_millis(120),
        )
        .unwrap_err();
        assert!(err.contains("did not answer"), "{err}");
    }
}
