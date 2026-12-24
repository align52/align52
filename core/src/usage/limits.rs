//! The limits of the agents' accounts (“Usage”), only as each agent itself
//! reports them; the service never asks a provider's server. Claude Code
//! answers its `get_usage` control request without a model request; Codex
//! writes what its server last said into its session files
//! ([`super::read::codex_limits`]); Antigravity tells its title script.
//! A window the provider reports as not there is absent, one the service
//! could not read is unknown; neither is ever zero.

use align52_proto::{
    LimitKind, LimitSource, LimitState, ProviderAdvice, ProviderHabit, ProviderHabits,
    ProviderModelShare, ProviderNamed, ProviderReading, ProviderShare, Time, UsageLimit,
};
use serde_json::Value;
use time::{OffsetDateTime, format_description::well_known::Rfc3339};

/// The id the control request is sent under.
const REQUEST_ID: &str = "align52-usage";
/// Maximum persisted readings retained per agent and window.
pub const HISTORY_CAP: usize = 2048;
/// Tolerance for small clock/rounding jitter in a window's reported reset time.
const RESET_JITTER_MS: u64 = 5 * 60_000;

/// One persisted reading of a limit window's used share.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct LimitReading {
    pub read: u64,
    pub percent: f64,
    pub resets: Option<u64>,
}

/// Stable database key for a [`LimitKind`].
pub fn kind_key(kind: LimitKind) -> &'static str {
    match kind {
        LimitKind::FiveHour => "five_hour",
        LimitKind::Weekly => "weekly",
        LimitKind::Model => "model",
        LimitKind::Spend => "spend",
        LimitKind::Other => "other",
    }
}

fn window_reset(prev: LimitReading, window_resets: Option<u64>, next: LimitReading) -> bool {
    if window_resets.is_some_and(|r| r <= next.read) {
        return true;
    }
    if let (Some(r1), Some(r2)) = (window_resets, next.resets)
        && r2.abs_diff(r1) > RESET_JITTER_MS
    {
        return true;
    }
    window_resets.is_none() && next.resets.is_none() && next.percent < prev.percent
}

/// Whether `next`, a reading of the same window as `prev`, can be the same
/// account's window going on: not when its reset time moved by more than a
/// few minutes or its share fell. A reading that cannot is read with whom
/// the agent is signed in as before it is kept.
pub fn continues(prev: &UsageLimit, next: &UsageLimit) -> bool {
    let (
        LimitState::Used {
            percent: p1,
            resets: r1,
        },
        LimitState::Used {
            percent: p2,
            resets: r2,
        },
    ) = (&prev.state, &next.state)
    else {
        return true;
    };
    let reading = |percent: f64, resets: Option<Time>, read: Time| LimitReading {
        read: read.get(),
        percent,
        resets: resets.map(Time::get),
    };
    let a = reading(*p1, *r1, prev.read);
    let b = reading(*p2, *r2, next.read);
    // A status line rounds the share `get_usage` gives to the whole point.
    !window_reset(a, a.resets, b) && *p2 + 1. >= *p1
}

/// Whether `email` is a well-formed single-line account address with no whitespace,
/// control characters, or Unicode format/bidi characters (`\p{Cf}`).
fn valid_account_email(email: &str) -> bool {
    static BAD: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let bad = BAD.get_or_init(|| regex::Regex::new(r"[\s\p{Cc}\p{Cf}]").unwrap());
    if email.is_empty() || email.len() > 320 || bad.is_match(email) {
        return false;
    }
    let Some((local, domain)) = email.split_once('@') else {
        return false;
    };
    !local.is_empty() && !domain.is_empty() && !domain.contains('@')
}

/// Whom Claude Code's `auth status --json` says it is signed in as: an
/// account with an email. Signed in with a key or through another provider,
/// or not at all, it names none. The key is made from the maker and the
/// email, never from a secret.
pub fn claude_account(status: &str) -> Option<align52_proto::UsageAccount> {
    let v: Value = serde_json::from_str(status.trim()).ok()?;
    if v.get("loggedIn").and_then(Value::as_bool) != Some(true) {
        return None;
    }
    let email = v.get("email")?.as_str()?;
    if !valid_account_email(email) {
        return None;
    }
    let lower = email.to_lowercase();
    Some(align52_proto::UsageAccount {
        key: crate::agents::digest(&[b"claude", lower.as_bytes()]),
        name: email.to_owned(),
    })
}

/// The plans a tool signs in to whose use counts toward an agent with a
/// ring here: `(tool, provider, agent)`. OpenCode 2.5 signs in to a ChatGPT
/// plan under the provider `openai`, which an API key uses too
/// (`packages/core/src/plugin/provider/chatgpt.ts`), so its use counts only
/// where OpenCode says that provider is signed in by plan alone. Its other
/// plans have no ring (`github-copilot`, `google-ai-plan`), and its Claude
/// (`claude-agent`) runs Claude Code, whose own transcript the Claude reader
/// counts already. Pi's turns are not recorded.
const PLANS: &[(&str, &str, &str)] = &[("opencode", "openai", "codex")];

/// The agent whose limits a turn of `agent` on `model` counts toward in
/// "This device": its own; for a tool that runs on other makers' plans
/// (Pi, OpenCode), the agent of the plan that paid for it ([`PLANS`]), where
/// the tool itself reports that provider as signed in by plan (`plans`, as
/// `(tool, provider)`). Else none: a key paid, or it is not known. `model`
/// is `provider/model`, as the tool records it.
pub fn paid_by(agent: &str, model: Option<&str>, plans: &[(String, String)]) -> Option<String> {
    if !matches!(agent, "opencode" | "pi") {
        return Some(agent.to_owned());
    }
    let (provider, _) = model?.trim().split_once('/')?;
    let by_plan = (plans.iter()).any(|(tool, p)| tool == agent && p == provider);
    (PLANS.iter())
        .find(|(tool, p, _)| by_plan && *tool == agent && *p == provider)
        .map(|(_, _, to)| (*to).to_owned())
}

/// Slices `readings` (sorted by `read ASC`) to the contiguous suffix belonging
/// to the current window up to `current_read`.
pub fn current_window(readings: &[LimitReading], current_read: u64) -> &[LimitReading] {
    let end = readings.partition_point(|r| r.read <= current_read);
    let up_to = &readings[..end];
    if up_to.is_empty() {
        return up_to;
    }
    let mut start = 0;
    let mut window_resets = up_to[0].resets;
    for i in 1..up_to.len() {
        if window_reset(up_to[i - 1], window_resets, up_to[i]) {
            start = i;
            window_resets = up_to[i].resets;
        } else {
            window_resets = up_to[i].resets.or(window_resets);
        }
    }
    &up_to[start..]
}

/// Percentage points of the window's used share that this device's own turns
/// do not explain. Counts an increase between two consecutive readings as
/// elsewhere only when this device recorded no turn of that agent overlapping
/// `(prev.read, next.read]`, summed within the current window. `None` until at
/// least two readings exist in the window.
///
/// A turn does not say which account it was made on. Where the agent has
/// more than one, `others` holds when its other accounts were read: two
/// readings with one of another account between them are not compared,
/// since the turns between them may be the other account's, and the later
/// one starts the comparison again.
pub fn elsewhere(
    readings: &[LimitReading],
    current_read: u64,
    current_percent: f64,
    turns: &[(u64, u64)],
    others: &[u64],
) -> Option<f64> {
    let window = current_window(readings, current_read);
    if window.len() < 2 {
        return None;
    }
    let mut total = 0.0;
    for pair in window.windows(2) {
        let (a, b) = (pair[0], pair[1]);
        let delta = b.percent - a.percent;
        if delta <= 0.0 || b.read <= a.read {
            continue;
        }
        let switched = others.iter().any(|&o| o > a.read && o < b.read);
        if switched {
            continue;
        }
        let local_turn = turns
            .iter()
            .any(|&(start, end)| end.max(start) > a.read && start <= b.read);
        if !local_turn {
            total += delta;
        }
    }
    Some(total.clamp(0.0, current_percent.max(0.0)))
}

/// Claude Code's arguments for a process that takes control requests on
/// standard input. Without session persistence its answer is empty.
pub const CLAUDE_ARGS: [&str; 6] = [
    "-p",
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--verbose",
];

pub fn claude_request() -> String {
    serde_json::json!({
        "type": "control_request",
        "request_id": REQUEST_ID,
        "request": {"subtype": "get_usage"},
    })
    .to_string()
        + "\n"
}

/// One reading of an agent's limits.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Reading {
    pub plan: Option<String>,
    pub limited: Option<bool>,
    pub windows: Vec<UsageLimit>,
    pub provider: Option<ProviderReading>,
}

/// One line of Claude Code's output: none until the answer to the request.
pub fn claude_answer(line: &str) -> Option<Result<Value, String>> {
    let v: Value = serde_json::from_str(line).ok()?;
    if v["type"] != "control_response" {
        return None;
    }
    let r = &v["response"];
    if r["request_id"].as_str().is_some_and(|id| id != REQUEST_ID) {
        return None;
    }
    if r["subtype"] == "error" {
        let why = r["error"]
            .as_str()
            .unwrap_or("Claude Code refused the request.");
        return Some(Err(why.chars().take(300).collect()));
    }
    Some(Ok(r.get("response").cloned().unwrap_or(Value::Null)))
}

fn percent_of(w: &Value) -> Option<f64> {
    [
        "utilization_precise",
        "utilization",
        "percent_precise",
        "percent",
        "used_percentage",
        "used_percent",
    ]
    .iter()
    .find_map(|k| w.get(*k)?.as_f64())
    .filter(|p| p.is_finite() && *p >= 0.)
}

/// A reset time as an RFC 3339 text, or seconds or milliseconds since 1970.
fn time_of(v: Option<&Value>) -> Option<Time> {
    let ms = match v? {
        Value::String(s) => {
            let t = OffsetDateTime::parse(s, &Rfc3339).ok()?;
            u64::try_from(t.unix_timestamp_nanos() / 1_000_000).ok()?
        }
        Value::Number(n) => {
            let n = n.as_f64()?;
            (if n > 1e12 { n } else { n * 1000. }) as u64
        }
        _ => return None,
    };
    Time::new(ms)
}

fn window(kind: LimitKind, name: &str, w: &Value, read: Time, source: LimitSource) -> UsageLimit {
    let state = match w {
        Value::Null => LimitState::Absent,
        w => match percent_of(w) {
            Some(percent) => LimitState::Used {
                percent,
                resets: time_of(w.get("resets_at").or_else(|| w.get("resetsAt"))),
            },
            None => LimitState::Unknown {
                why: "The agent named no share used.".into(),
            },
        },
    };
    UsageLimit {
        kind,
        name: name.into(),
        state,
        read,
        source,
        elsewhere: None,
    }
}

fn push(out: &mut Vec<UsageLimit>, l: UsageLimit) {
    if !out.iter().any(|o| o.kind == l.kind && o.name == l.name) {
        out.push(l);
    }
}

/// The kind a window's own name says.
fn kind_named(name: &str) -> Option<LimitKind> {
    let n = name.to_ascii_lowercase();
    if n.contains("five_hour") || n.contains("5h") || n.contains("five-hour") {
        Some(LimitKind::FiveHour)
    } else if n.contains("seven_day") || n.contains("week") || n.contains("7d") {
        Some(LimitKind::Weekly)
    } else {
        None
    }
}

/// What `get_usage` answered: `rate_limits.five_hour` and `.seven_day`, the
/// per-model windows, the spend beyond the plan, the plan and whether the
/// account has a subscription's limits at all.
pub fn claude_reading(v: &Value, read: Time) -> Result<Reading, String> {
    if !v.is_object() {
        return Err("Claude Code answered without its usage.".into());
    }
    let source = LimitSource::GetUsage;
    let rl = v.get("rate_limits").filter(|r| r.is_object()).unwrap_or(v);
    let mut out = vec![];
    for (key, kind) in [
        ("five_hour", LimitKind::FiveHour),
        ("seven_day", LimitKind::Weekly),
    ] {
        out.push(match rl.get(key) {
            Some(w) => window(kind, key, w, read, source),
            None => UsageLimit {
                kind,
                name: key.into(),
                state: LimitState::Unknown {
                    why: "Claude Code's answer did not name this window.".into(),
                },
                read,
                source,
                elsewhere: None,
            },
        });
    }
    // Further windows of `rate_limits` are named after the window they
    // narrow: `seven_day_opus` is one model's weekly window. Its other keys
    // (the spend, lists, settings) are no windows, whatever they hold.
    for (key, w) in rl.as_object().into_iter().flatten() {
        let model = key
            .strip_prefix("seven_day_")
            .or_else(|| key.strip_prefix("five_hour_"));
        if let Some(model) = model.filter(|_| w.is_object() && percent_of(w).is_some()) {
            push(&mut out, window(LimitKind::Model, model, w, read, source));
        }
    }
    let list = |key: &str| {
        (v.get(key).or_else(|| rl.get(key)))
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default()
    };
    for w in list("model_scoped") {
        let name = ["model", "group", "name", "display_name", "scope"]
            .iter()
            .find_map(|k| w.get(*k)?.as_str());
        if let Some(name) = name {
            push(&mut out, window(LimitKind::Model, name, &w, read, source));
        }
    }
    for w in list("limits") {
        let kind_text = w.get("kind").and_then(Value::as_str).unwrap_or("");
        // What a limit is narrowed to: a model in `scope.model`, or a
        // surface in `scope.surface`; an earlier answer named the model in
        // `scope` or `group` itself. A group that only repeats the window
        // ("weekly") narrows nothing.
        let named = |at: &str| {
            w.pointer(at)
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
        };
        let model = named("/scope/model/display_name")
            .or_else(|| named("/scope/model/id"))
            .or_else(|| named("/scope"))
            .or_else(|| named("/group").filter(|g| kind_named(g).is_none()))
            .filter(|g| !matches!(*g, "account" | "organization" | "global"));
        let (kind, name) = match (model, named("/scope/surface"), kind_named(kind_text)) {
            (Some(m), _, _) => (LimitKind::Model, m.to_owned()),
            (None, Some(surface), _) => (LimitKind::Other, surface.to_owned()),
            (None, None, Some(k)) => (k, kind_text.to_owned()),
            (None, None, None) if !kind_text.is_empty() => (LimitKind::Other, kind_text.to_owned()),
            _ => continue,
        };
        // `rate_limits` already said the account's own windows.
        if matches!(kind, LimitKind::FiveHour | LimitKind::Weekly)
            && out
                .iter()
                .any(|o| o.kind == kind && !matches!(o.state, LimitState::Unknown { .. }))
        {
            continue;
        }
        out.retain(|o| !(o.kind == kind && matches!(o.state, LimitState::Unknown { .. })));
        push(&mut out, window(kind, &name, &w, read, source));
    }
    // The spend beyond the plan, said once: `spend`, or `extra_usage` in an
    // earlier answer. Switched off, there is no such limit, whatever share
    // the answer names beside it.
    for key in ["spend", "extra_usage"] {
        let Some(w) = v.get(key).or_else(|| rl.get(key)) else {
            continue;
        };
        let off = w.is_null()
            || ["enabled", "is_enabled"]
                .iter()
                .any(|k| w.get(*k) == Some(&Value::Bool(false)));
        if off {
            push(
                &mut out,
                window(LimitKind::Spend, "spend", &Value::Null, read, source),
            );
        } else if percent_of(w).is_some() {
            push(&mut out, window(LimitKind::Spend, "spend", w, read, source));
        } else if ["enabled", "is_enabled"]
            .iter()
            .any(|k| w.get(*k) == Some(&Value::Bool(true)))
        {
            let mut spend = window(LimitKind::Spend, "spend", w, read, source);
            spend.state = LimitState::Unknown { why: "On".into() };
            push(&mut out, spend);
        } else {
            continue;
        }
        break;
    }
    Ok(Reading {
        plan: v["subscription_type"].as_str().map(str::to_owned),
        limited: v["rate_limits_available"].as_bool(),
        windows: out,
        provider: provider(v, rl, read),
    })
}

/// Rows of a list the provider gives, at most this many.
const ROWS: usize = 32;

fn text(w: &Value, keys: &[&str]) -> Option<String> {
    let t = keys.iter().find_map(|k| w.get(*k)?.as_str())?.trim();
    (!t.is_empty()).then(|| t.chars().take(200).collect())
}

fn share(w: &Value, keys: &[&str]) -> Option<f64> {
    (keys.iter().find_map(|k| w.get(*k)?.as_f64())).filter(|p| p.is_finite() && *p >= 0.)
}

fn rows<'a>(w: Option<&'a Value>, key: &str) -> impl Iterator<Item = &'a Value> {
    (w.and_then(|w| w.get(key)).and_then(Value::as_array))
        .into_iter()
        .flatten()
        .take(ROWS)
}

/// What `get_usage` says of the week beyond its windows, by field name, each
/// field it does not name absent: the share of the weekly window per surface,
/// each model's share of the weekly allowance, and the provider's reading of
/// the day and the week. The fix it offers as a prompt for an agent is no
/// figure and is left unread.
fn provider(v: &Value, rl: &Value, read: Time) -> Option<ProviderReading> {
    let breakdown = rl.get("seven_day_breakdown").filter(|b| b.is_object());
    let behaviors = v.get("behaviors").filter(|b| b.is_object());
    let limits = rl.get("limits").and_then(Value::as_array);
    let models: Vec<ProviderModelShare> = rows(Some(rl), "weekly_scoped_shares")
        .filter_map(|s| {
            // The window it measures is the limit at its index.
            let limit = (s.get("limit_index").and_then(Value::as_u64))
                .and_then(|i| limits?.get(usize::try_from(i).ok()?));
            let name = limit
                .and_then(|l| {
                    (l.pointer("/scope/model/display_name")
                        .and_then(Value::as_str))
                    .or_else(|| l.pointer("/scope/model/id").and_then(Value::as_str))
                    .or_else(|| l.pointer("/scope/surface").and_then(Value::as_str))
                    .map(str::to_owned)
                    .or_else(|| text(l, &["kind"]))
                })
                .or_else(|| text(s, &["name", "display_name"]))?;
            Some(ProviderModelShare {
                name: name.chars().take(200).collect(),
                used_percent_of_weekly: share(s, &["used_percent_of_weekly"]),
                allowance_percent_of_weekly: share(s, &["allowance_percent_of_weekly"]),
            })
        })
        .collect();
    let surfaces: Vec<ProviderShare> = rows(breakdown, "rows")
        .filter_map(|r| {
            Some(ProviderShare {
                key: text(r, &["key"])?,
                name: text(r, &["display_name", "name"]),
                percent: share(r, &["percent"]),
                percent_of_limit: share(r, &["percent_of_limit"]),
            })
        })
        .collect();
    let habits = |b: Option<&Value>| {
        let b = b.filter(|b| b.is_object())?;
        let named = |key: &str| {
            rows(Some(b), key)
                .filter_map(|r| {
                    Some(ProviderNamed {
                        name: text(r, &["name", "display_name", "key"])?,
                        percent: share(r, &["pct", "percent"]),
                    })
                })
                .collect()
        };
        Some(ProviderHabits {
            requests: b.get("request_count").and_then(Value::as_u64),
            sessions: b.get("session_count").and_then(Value::as_u64),
            habits: rows(Some(b), "behaviors")
                .filter_map(|r| {
                    Some(ProviderHabit {
                        key: text(r, &["key"])?,
                        percent: share(r, &["pct", "percent"]),
                        count: r.get("count").and_then(Value::as_u64),
                    })
                })
                .collect(),
            advice: rows(Some(b), "recommendations")
                .filter_map(|r| {
                    Some(ProviderAdvice {
                        key: text(r, &["key"])?,
                        percent: share(r, &["pct", "percent"]),
                        title: text(r, &["title"])?,
                        detail: text(r, &["detail"]),
                    })
                })
                .collect(),
            agents: named("agents"),
            skills: named("skills"),
            plugins: named("plugins"),
            mcp_servers: named("mcp_servers"),
        })
    };
    let day = habits(behaviors.and_then(|b| b.get("day")));
    let week = habits(behaviors.and_then(|b| b.get("week")));
    if surfaces.is_empty() && models.is_empty() && day.is_none() && week.is_none() {
        return None;
    }
    Some(ProviderReading {
        read,
        window_started: time_of(breakdown.and_then(|b| b.get("window_started_at"))),
        surfaces,
        models,
        day,
        week,
    })
}

/// Claude Code's status line input: `rate_limits.five_hour` and
/// `.seven_day`, each `{used_percentage, resets_at}` in seconds. Before its
/// first answer a session has no `rate_limits`; then nothing is read.
pub fn status_line(p: &Value, read: Time) -> Vec<UsageLimit> {
    let Some(rl) = p.get("rate_limits").filter(|r| r.is_object()) else {
        return vec![];
    };
    [
        ("five_hour", LimitKind::FiveHour),
        ("seven_day", LimitKind::Weekly),
    ]
    .into_iter()
    .map(|(key, kind)| {
        let w = rl.get(key).unwrap_or(&Value::Null);
        window(kind, key, w, read, LimitSource::StatusLine)
    })
    .collect()
}

/// Antigravity's status: `quota.<bucket>.{remaining_fraction, reset_time}`.
pub fn agy_quota(p: &Value, read: Time) -> Vec<UsageLimit> {
    let mut out = vec![];
    for (bucket, b) in p["quota"].as_object().into_iter().flatten() {
        if bucket.trim().is_empty() || bucket.len() > 256 {
            continue;
        }
        let state = if b["disabled"] == true {
            LimitState::Absent
        } else if let Some(remaining) = b["remaining_fraction"].as_f64() {
            if !(0. ..=1.).contains(&remaining) {
                continue;
            }
            let resets = time_of(b.get("reset_time")).or_else(|| {
                let secs = b["reset_in_seconds"].as_f64()?;
                if !secs.is_finite() || secs < 0. {
                    return None;
                }
                let ms = (secs * 1000.).round() as u64;
                Time::new(read.get().checked_add(ms)?)
            });
            LimitState::Used {
                percent: (1. - remaining) * 100.,
                resets,
            }
        } else if b["remaining_amount"].as_f64().is_some_and(|n| n >= 0.) {
            LimitState::Unknown {
                why: "Antigravity reported an amount remaining without a percentage.".into(),
            }
        } else {
            continue;
        };
        out.push(UsageLimit {
            kind: kind_named(bucket).unwrap_or(LimitKind::Other),
            name: bucket.clone(),
            state,
            read,
            source: LimitSource::StatusPayload,
            elsewhere: None,
        });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_turn_of_pi_or_opencode_counts_toward_a_plan_only_where_a_plan_is_known_to_have_paid() {
        let none: &[(String, String)] = &[];
        let plan = |tool: &str, provider: &str| (tool.to_owned(), provider.to_owned());
        // On a key, as far as the app can tell: never, whatever the maker.
        for model in [
            "openai/gpt-made-up",
            "anthropic/claude-made-up",
            "openai-codex/gpt-made-up",
        ] {
            assert_eq!(paid_by("opencode", Some(model), none), None, "{model}");
            assert_eq!(paid_by("pi", Some(model), none), None, "{model}");
        }
        // OpenCode signed in to ChatGPT by plan, by its own word: Codex's.
        let chatgpt = [plan("opencode", "openai")];
        assert_eq!(
            paid_by("opencode", Some("openai/gpt-made-up"), &chatgpt),
            Some("codex".into())
        );
        // OpenCode's word is not Pi's; Pi's turns are not recorded at all.
        assert_eq!(paid_by("pi", Some("openai/gpt-made-up"), &chatgpt), None);
        // A plan without a ring here (GitHub Copilot, Google AI Ultra), or
        // no provider named: nothing.
        let others = [
            plan("opencode", "github-copilot"),
            plan("opencode", "google-ai-plan"),
        ];
        for model in [
            "github-copilot/gpt-made-up",
            "google-ai-plan/gemini-made-up",
            "gpt-made-up",
        ] {
            assert_eq!(paid_by("opencode", Some(model), &others), None, "{model}");
        }
        // Claude through OpenCode runs Claude Code, whose own transcript the
        // Claude reader already counts: nothing more.
        let agent = [plan("opencode", "claude-agent")];
        let claude = Some("claude-agent/opus#high");
        assert_eq!(paid_by("opencode", claude, &agent), None);
        assert_eq!(paid_by("opencode", None, &chatgpt), None);
        // An agent's own turns stay its own, with every account.
        assert_eq!(
            paid_by("codex", Some("gpt-made-up"), none),
            Some("codex".into())
        );
        assert_eq!(paid_by("claude", None, none), Some("claude".into()));
    }

    fn t(ms: u64) -> Time {
        Time::new(ms).unwrap()
    }

    /// The shape Claude Code 2.1.333 answered with on a Max plan on
    /// 2 December 2026 (figures changed): no five-hour window, the spend
    /// switched off inside `rate_limits`, and one model's weekly window said
    /// twice, in `limits` under the group "weekly" and in `model_scoped`.
    #[test]
    fn the_answer_of_a_max_plan_reads_as_three_windows_and_no_spend() {
        let answer = json!({
            "subscription_type": "max",
            "rate_limits_available": true,
            "rate_limits": {
                "five_hour": null,
                "seven_day": {"utilization": 25, "utilization_precise": 24.8, "resets_at": "2026-12-07T22:00:00.521494+00:00", "limit_dollars": null},
                "seven_day_opus": null,
                "seven_day_sonnet": null,
                "pace": null,
                "extra_usage": {"is_enabled": false, "utilization": null, "user_disabled": true},
                "limits": [
                    {"kind": "weekly_all", "group": "weekly", "percent": 25, "percent_precise": 24.8, "resets_at": "2026-12-07T22:00:00.521494+00:00", "scope": null, "is_active": true},
                    {"kind": "weekly_scoped", "group": "weekly", "percent": 17, "percent_precise": 17, "resets_at": "2026-12-07T22:00:00.521661+00:00",
                     "scope": {"model": {"id": null, "display_name": "Fable"}, "surface": null}, "is_active": false}
                ],
                "spend": {"used": {"amount_minor": 0, "currency": "USD"}, "limit": null, "percent": 0, "enabled": false},
                "seven_day_breakdown": {"rows": [{"key": "claude_code", "percent": 100, "percent_of_limit": 25}]},
                "weekly_scoped_shares": [{"limit_index": 1, "used_percent_of_weekly": 8}],
                "model_scoped": [{"display_name": "Fable", "utilization": 17, "resets_at": "2026-12-07T22:00:00.521661+00:00"}]
            }
        });
        let r = claude_reading(&answer, t(5)).unwrap();
        let said: Vec<_> = r
            .windows
            .iter()
            .map(|w| {
                let share = match &w.state {
                    LimitState::Used { percent, .. } => format!("{percent}"),
                    LimitState::Absent => "absent".into(),
                    LimitState::Unknown { .. } => "unknown".into(),
                };
                (w.kind, w.name.as_str(), share)
            })
            .collect();
        assert_eq!(
            said,
            [
                (LimitKind::FiveHour, "five_hour", "absent".to_owned()),
                (LimitKind::Weekly, "seven_day", "24.8".to_owned()),
                (LimitKind::Model, "Fable", "17".to_owned()),
                (LimitKind::Spend, "spend", "absent".to_owned()),
            ]
        );
        assert_eq!((r.plan.as_deref(), r.limited), (Some("max"), Some(true)));
    }

    /// The rest of the same answer (figures and names changed): the share of
    /// the weekly window per surface, a model's share of the weekly
    /// allowance, and the provider's reading of the day and the week, with a
    /// field this reader does not know and the fix it offers as a prompt.
    #[test]
    fn the_providers_reading_of_the_week_passes_through_by_field_name() {
        let answer = json!({
            "subscription_type": "max",
            "rate_limits": {
                "seven_day": {"utilization": 21, "resets_at": "2026-12-07T22:00:00Z"},
                "limits": [
                    {"kind": "weekly_all", "group": "weekly", "percent": 21, "scope": null},
                    {"kind": "weekly_scoped", "group": "weekly", "percent": 15,
                     "scope": {"model": {"id": null, "display_name": "Fable"}, "surface": null}}
                ],
                "seven_day_breakdown": {
                    "as_of": "2026-12-01T21:35:04.551468+00:00",
                    "window_started_at": "2026-11-30T22:00:00.521494+00:00",
                    "rows": [
                        {"key": "claude_code", "display_name": "Claude Code", "percent": 100, "percent_of_limit": 21},
                        {"key": "chat", "display_name": "Chats", "percent": 0, "percent_of_limit": 0},
                        {"display_name": "A row without its key"}
                    ]
                },
                "weekly_scoped_shares": [{"limit_index": 1, "used_percent_of_weekly": 8, "allowance_percent_of_weekly": 50}],
                "a_newer_field": {"rows": [1, 2]}
            },
            "behaviors": {
                "day": {"request_count": 4000, "session_count": 5, "behaviors": [], "recommendations": []},
                "week": {
                    "recommendations": [
                        {"key": "cron", "pct": 100, "title": "Review sessions active over many hours", "detail": "whole sessions with requests in 8 or more separate hours"},
                        {"key": "agent", "pct": 74, "title": "Check which model \"general-purpose\" subagents use"},
                        {"key": "untitled", "pct": 3}
                    ],
                    "fix": {"keys": ["agent"], "messages": ["Fix what /usage flagged."]},
                    "request_count": 9000,
                    "session_count": 60,
                    "behaviors": [
                        {"key": "subagent_heavy", "pct": 100, "count": 3},
                        {"key": "long_context", "pct": 87, "count": 6000}
                    ],
                    "agents": [{"name": "general-purpose", "pct": 74}],
                    "skills": [],
                    "plugins": [],
                    "mcp_servers": [],
                    "something_new": 1
                }
            }
        });
        let p = claude_reading(&answer, t(5)).unwrap().provider.unwrap();
        assert_eq!(p.read, t(5));
        assert_eq!(p.window_started, Some(t(1_796_076_000_521)));
        let surfaces: Vec<_> = (p.surfaces.iter())
            .map(|s| {
                (
                    s.key.as_str(),
                    s.name.as_deref(),
                    s.percent,
                    s.percent_of_limit,
                )
            })
            .collect();
        assert_eq!(
            surfaces,
            [
                ("claude_code", Some("Claude Code"), Some(100.), Some(21.)),
                ("chat", Some("Chats"), Some(0.), Some(0.)),
            ]
        );
        assert_eq!(p.models.len(), 1);
        assert_eq!(
            (
                p.models[0].name.as_str(),
                p.models[0].used_percent_of_weekly,
                p.models[0].allowance_percent_of_weekly
            ),
            ("Fable", Some(8.), Some(50.))
        );
        let day = p.day.unwrap();
        assert_eq!((day.requests, day.sessions), (Some(4000), Some(5)));
        let week = p.week.unwrap();
        assert_eq!((week.requests, week.sessions), (Some(9000), Some(60)));
        let habits: Vec<_> = (week.habits.iter())
            .map(|h| (h.key.as_str(), h.percent, h.count))
            .collect();
        assert_eq!(
            habits,
            [
                ("subagent_heavy", Some(100.), Some(3)),
                ("long_context", Some(87.), Some(6000))
            ]
        );
        // Advice without a title of the provider's is none.
        let titles: Vec<_> = week.advice.iter().map(|a| a.title.as_str()).collect();
        assert_eq!(
            titles,
            [
                "Review sessions active over many hours",
                "Check which model \"general-purpose\" subagents use"
            ]
        );
        assert_eq!(week.agents[0].name, "general-purpose");
        assert_eq!(week.agents[0].percent, Some(74.));
        // An answer that says nothing of the week has no reading of it.
        let bare = json!({"rate_limits": {"seven_day": {"utilization": 1}}});
        assert_eq!(claude_reading(&bare, t(5)).unwrap().provider, None);
    }

    #[test]
    fn an_absent_five_hour_window_is_absent_and_a_missing_one_unknown() {
        let answer = json!({
            "rate_limits": {
                "five_hour": null,
                "seven_day": {"utilization": 21.0, "utilization_precise": 21.4, "resets_at": "2026-12-08T11:33:00Z"},
                "seven_day_opus": {"utilization": 3.0, "resets_at": "2026-12-08T11:33:00Z"},
                "unknown_window": "words"
            },
            "limits": [{"kind": "five_hour", "percent": 9.0}, {"kind": "seven_day", "group": "sonnet", "percent": 2.5, "resets_at": 1800000000}],
            "spend": null,
            "subscription_type": "max",
            "rate_limits_available": true,
            "unknown_field": {"a": 1}
        });
        let r = claude_reading(&answer, t(5)).unwrap();
        let find = |kind, name: &str| {
            r.windows
                .iter()
                .find(|w| w.kind == kind && w.name == name)
                .map(|w| w.state.clone())
        };
        assert_eq!(
            find(LimitKind::FiveHour, "five_hour"),
            Some(LimitState::Absent)
        );
        assert_eq!(
            find(LimitKind::Weekly, "seven_day"),
            Some(LimitState::Used {
                percent: 21.4,
                resets: Time::new(1_796_729_580_000)
            })
        );
        assert!(matches!(
            find(LimitKind::Model, "opus"),
            Some(LimitState::Used { percent: 3.0, .. })
        ));
        assert_eq!(
            find(LimitKind::Model, "sonnet"),
            Some(LimitState::Used {
                percent: 2.5,
                resets: Time::new(1_800_000_000_000)
            })
        );
        // `rate_limits` said there is no five-hour window; `limits` does not add one.
        assert_eq!(
            r.windows
                .iter()
                .filter(|w| w.kind == LimitKind::FiveHour)
                .count(),
            1
        );
        assert_eq!(find(LimitKind::Spend, "spend"), Some(LimitState::Absent));
        let enabled = claude_reading(&json!({"extra_usage": {"is_enabled": true}}), t(5)).unwrap();
        assert!(enabled.windows.iter().any(|w| w.kind == LimitKind::Spend
            && matches!(&w.state, LimitState::Unknown { why } if why == "On")));
        assert_eq!((r.plan.as_deref(), r.limited), (Some("max"), Some(true)));

        let bare = claude_reading(&json!({"subscription_type": "pro"}), t(5)).unwrap();
        assert!(
            bare.windows
                .iter()
                .all(|w| matches!(w.state, LimitState::Unknown { .. }))
        );
        assert!(claude_reading(&Value::Null, t(5)).is_err());
    }

    #[test]
    fn the_answer_is_found_by_its_request_and_a_refusal_is_said() {
        assert!(claude_answer(r#"{"type":"system","subtype":"init"}"#).is_none());
        assert!(claude_answer("not json").is_none());
        let ok = claude_answer(
            r#"{"type":"control_response","response":{"subtype":"success","request_id":"align52-usage","response":{"rate_limits":{}}}}"#,
        );
        assert!(matches!(ok, Some(Ok(v)) if v["rate_limits"].is_object()));
        let refused = claude_answer(
            r#"{"type":"control_response","response":{"subtype":"error","request_id":"align52-usage","error":"Unknown subtype"}}"#,
        );
        assert_eq!(refused, Some(Err("Unknown subtype".into())));
        assert!(claude_request().ends_with('\n'));
    }

    #[test]
    fn the_status_line_says_its_windows_after_the_first_answer() {
        assert!(status_line(&json!({"model": {}}), t(1)).is_empty());
        let rows = status_line(
            &json!({"rate_limits": {"seven_day": {"used_percentage": 40, "resets_at": 1800000000}}}),
            t(1),
        );
        assert_eq!(rows[0].state, LimitState::Absent);
        assert_eq!(
            rows[1].state,
            LimitState::Used {
                percent: 40.,
                resets: Time::new(1_800_000_000_000)
            }
        );
    }

    #[test]
    fn antigravity_reads_only_reported_windows() {
        let read = t(1_800_000_000_000);
        let rows = agy_quota(
            &json!({"quota": {
                "gemini-weekly": {"remaining_fraction": 0.75, "reset_time": "2027-01-15T08:00:00Z", "reset_in_seconds": 18},
                "gemini-5h": {"remaining_fraction": 0, "reset_in_seconds": 90},
                "credits": {"remaining_amount": 120},
                "off": {"disabled": true, "remaining_fraction": 0},
                "odd": {"remaining_fraction": 2}
            }}),
            read,
        );
        assert_eq!(rows.len(), 4);
        assert!(
            rows.iter()
                .all(|w| w.read == read && w.source == LimitSource::StatusPayload)
        );
        let row = |name| rows.iter().find(|w| w.name == name).unwrap();
        assert_eq!(row("gemini-weekly").kind, LimitKind::Weekly);
        assert_eq!(
            row("gemini-weekly").state,
            LimitState::Used {
                percent: 25.,
                resets: Time::new(1_800_000_000_000),
            }
        );
        assert_eq!(row("gemini-5h").kind, LimitKind::FiveHour);
        assert_eq!(
            row("gemini-5h").state,
            LimitState::Used {
                percent: 100.,
                resets: Time::new(read.get() + 90_000),
            }
        );
        assert!(matches!(row("credits").state, LimitState::Unknown { .. }));
        assert_eq!(row("off").state, LimitState::Absent);
    }

    #[test]
    fn antigravity_skips_missing_or_malformed_quota() {
        for p in [
            json!({}),
            json!({"quota": []}),
            json!({"quota": {
                "gemini-5h": {"remaining_fraction": "half"}, "bad": {"remaining_fraction": -1},
                "empty": {}, " ": {"remaining_fraction": 1}
            }}),
        ] {
            assert!(agy_quota(&p, t(1)).is_empty());
        }
    }

    #[test]
    fn antigravity_reads_documented_statusline_payload_and_fractional_countdown() {
        let read = t(1_800_000_000_000);
        let documented = json!({
            "cwd": "/tmp/demo",
            "session_id": "12345678-abcd-ef01-2345-6789abcdef01",
            "conversation_id": "12345678-abcd-ef01-2345-6789abcdef01",
            "transcript_path": "/tmp/demo/transcript.jsonl",
            "model": {"id": "Gemini 4 Argon (Medium)", "display_name": "Gemini 4 Argon (Medium)", "effort": "medium"},
            "version": "1.5.23",
            "product": "antigravity",
            "quota": {
                "gemini-weekly": {
                    "remaining_fraction": 0.9378,
                    "reset_time": "2026-07-06T07:50:32Z",
                    "reset_in_seconds": 560580
                },
                "gemini-5h": {
                    "remaining_fraction": 0.5,
                    "reset_in_seconds": 12.5
                }
            },
            "agent_state": "idle",
            "plan_tier": "Pro"
        });
        let rows = agy_quota(&documented, read);
        assert_eq!(rows.len(), 2);
        let weekly = rows.iter().find(|r| r.name == "gemini-weekly").unwrap();
        assert_eq!(weekly.kind, LimitKind::Weekly);
        assert_eq!(weekly.source, LimitSource::StatusPayload);
        match weekly.state {
            LimitState::Used { percent, resets } => {
                assert!((percent - 6.22).abs() < 0.01);
                assert_eq!(resets, time_of(Some(&json!("2026-07-06T07:50:32Z"))));
            }
            ref other => panic!("unexpected weekly state: {other:?}"),
        }
        let five_h = rows.iter().find(|r| r.name == "gemini-5h").unwrap();
        assert_eq!(five_h.kind, LimitKind::FiveHour);
        assert_eq!(
            five_h.state,
            LimitState::Used {
                percent: 50.,
                resets: Some(t(read.get() + 12_500)),
            }
        );
    }

    #[test]
    fn elsewhere_accumulates_unexplained_jumps_respects_turns_and_resets_at_window_reset() {
        let r = |read, percent, resets| LimitReading {
            read,
            percent,
            resets,
        };
        // Fewer than two readings in the window gives None.
        assert_eq!(elsewhere(&[], 1_000, 10.0, &[], &[]), None);
        assert_eq!(
            elsewhere(&[r(1_000, 10.0, Some(50_000))], 1_000, 10.0, &[], &[]),
            None
        );

        // Two readings with no increase gives Some(0.0).
        let flat = [r(1_000, 10.0, Some(50_000)), r(2_000, 10.0, Some(50_000))];
        assert_eq!(elsewhere(&flat, 2_000, 10.0, &[], &[]), Some(0.0));

        // Consecutive readings with and without overlapping local turns, plus minor reset jitter.
        let readings = [
            r(1_000, 10.0, Some(50_000)),
            r(2_000, 18.0, Some(52_000)), // +8, no local turn (turn ending at 1_000 does not count)
            r(3_000, 28.0, Some(50_500)), // +10, explained by turn [2_200, 2_500]
            r(4_000, 33.0, Some(50_000)), // +5, explained by turn [2_900, 3_100] overlapping (3_000, 4_000]
            r(5_000, 39.0, Some(50_000)), // +6, no local turn (turn starting at 5_100 is after)
        ];
        let turns = [(500, 1_000), (2_200, 2_500), (2_900, 3_100), (5_100, 5_400)];
        let got = elsewhere(&readings, 5_000, 39.0, &turns, &[]).unwrap();
        assert!((got - 14.0).abs() < 1e-9, "got {got}");

        // After the window resets at 50_000, first reading yields None, second starts fresh.
        let after_reset = [
            r(1_000, 10.0, Some(50_000)),
            r(2_000, 25.0, Some(50_000)),
            r(55_000, 3.0, Some(105_000)),
        ];
        assert_eq!(elsewhere(&after_reset, 55_000, 3.0, &[], &[]), None);

        let two_after_reset = [
            r(1_000, 10.0, Some(50_000)),
            r(2_000, 25.0, Some(50_000)),
            r(55_000, 3.0, Some(105_000)),
            r(60_000, 9.5, Some(105_000)),
        ];
        let got = elsewhere(&two_after_reset, 60_000, 9.5, &[], &[]).unwrap();
        assert!((got - 6.5).abs() < 1e-9, "got {got}");
    }

    #[test]
    fn limit_history_persists_in_store_and_bounds_entries_per_window() {
        let dir = std::env::temp_dir().join(format!("tt-limhist-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let db = dir.join("core.db");
        {
            let (mut store, _) = crate::store::Store::open(&db, t(1)).unwrap();
            let tx = store.begin().unwrap();
            for i in 0..(HISTORY_CAP as u64 + 12) {
                tx.usage_record_limit_reading(
                    "claude",
                    "",
                    LimitKind::Weekly,
                    "seven_day",
                    10_000 + i * 1_000,
                    (i % 100) as f64,
                    Some(999_999_999),
                )
                .unwrap();
            }
            tx.commit().unwrap();
        }
        // Reopen the store: history survives and stays capped at HISTORY_CAP newest readings.
        let (mut store, _) = crate::store::Store::open(&db, t(2)).unwrap();
        let hist = store
            .begin()
            .unwrap()
            .usage_limit_history("claude", "", LimitKind::Weekly, "seven_day")
            .unwrap();
        assert_eq!(hist.len(), HISTORY_CAP);
        assert_eq!(hist.first().unwrap().read, 10_000 + 12 * 1_000);
        assert_eq!(
            hist.last().unwrap().read,
            10_000 + (HISTORY_CAP as u64 + 11) * 1_000
        );
        drop(store);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn claude_account_refuses_whitespace_control_format_and_malformed_emails() {
        assert!(claude_account(r#"{"loggedIn":true,"email":"ada@example.com"}"#).is_some());
        for bad in [
            "{\"loggedIn\":true,\"email\":\"evil\u{202e}moc.elpmaxe@a\"}",
            "{\"loggedIn\":true,\"email\":\"bad\\nline@example.com\"}",
            "{\"loggedIn\":true,\"email\":\"ada lovelace@example.com\"}",
            "{\"loggedIn\":true,\"email\":\" ada@example.com\"}",
            "{\"loggedIn\":true,\"email\":\"ada\u{200b}@example.com\"}",
            "{\"loggedIn\":true,\"email\":\"ada\\u001b[31m@example.com\"}",
            "{\"loggedIn\":true,\"email\":\"@example.com\"}",
            "{\"loggedIn\":true,\"email\":\"ada@\"}",
            "{\"loggedIn\":true,\"email\":\"a@b@c.com\"}",
        ] {
            assert_eq!(claude_account(bad), None, "expected None for {bad}");
        }
    }
}
