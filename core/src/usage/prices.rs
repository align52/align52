//! API list prices for models (“Statistics”): fetched off the main loop from
//! LiteLLM's public JSON price list with a plain GET, cached in the service's
//! data folder, refreshed at most once a day, and read from cache when
//! offline. Remote services use their local cache. A model without a known
//! price yields `None` — never a guess.

use crate::calls::aside;
use crate::http::{self, Body, Request};
use crate::serve::Core;
use align52_proto::{Tokens, UsageSession, UsageTurn};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, HashMap};
use std::path::Path;
use std::sync::mpsc;
use std::time::{Duration, UNIX_EPOCH};

/// LiteLLM's public list-price table.
#[cfg_attr(feature = "fixtures", allow(dead_code))]
pub const URL: &str =
    "https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json";
/// Compact price cache written inside the service's data folder.
pub const CACHE_FILE: &str = "model-prices.json";

const DAY_MS: u64 = 86_400_000;
const RETRY_MS: u64 = 15 * 60_000;
const TIMEOUT: Duration = Duration::from_secs(15);
/// LiteLLM's full JSON is several megabytes and grows as models are added.
const MAX_BYTES: usize = 32 << 20;

/// Per-token list prices in US dollars for one model.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct ModelPrice {
    pub input_cost_per_token: f64,
    pub output_cost_per_token: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cache_read_input_token_cost: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cache_creation_input_token_cost: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output_cost_per_reasoning_token: Option<f64>,
}

#[derive(Serialize, Deserialize)]
struct CacheDoc {
    #[serde(default)]
    fetched_at: u64,
    models: BTreeMap<String, ModelPrice>,
}

/// Lookup table of model list prices.
#[derive(Clone, Debug, Default)]
pub struct PriceTable {
    exact: HashMap<String, ModelPrice>,
    lower: HashMap<String, ModelPrice>,
    /// Lookup by model id after the last `/` (lowercased) across providers:
    /// `Some(price)` when every matching entry agrees on `(input, output,
    /// cache_read, cache_write)`, or `None` when entries disagree (presence
    /// still marks the id as a model the price list knows).
    by_suffix: HashMap<String, Option<ModelPrice>>,
}

impl PriceTable {
    fn from_map(models: BTreeMap<String, ModelPrice>) -> Self {
        let mut exact = HashMap::with_capacity(models.len());
        let mut lower = HashMap::with_capacity(models.len());
        let mut by_suffix: HashMap<String, Option<ModelPrice>> = HashMap::new();
        for (name, price) in models {
            if let Some((_, tail)) = name.rsplit_once('/') {
                let tail_lower = tail.to_ascii_lowercase();
                if !tail_lower.is_empty() {
                    by_suffix
                        .entry(tail_lower)
                        .and_modify(|slot| {
                            if let Some(prev) = slot {
                                if !same_rates(*prev, price) {
                                    *slot = None;
                                } else if prev.output_cost_per_reasoning_token
                                    != price.output_cost_per_reasoning_token
                                {
                                    prev.output_cost_per_reasoning_token = None;
                                }
                            }
                        })
                        .or_insert(Some(price));
                }
            }
            lower.entry(name.to_ascii_lowercase()).or_insert(price);
            exact.insert(name, price);
        }
        Self {
            exact,
            lower,
            by_suffix,
        }
    }

    pub fn is_empty(&self) -> bool {
        self.exact.is_empty()
    }

    fn get(&self, key: &str) -> Option<ModelPrice> {
        self.exact
            .get(key)
            .copied()
            .or_else(|| self.lower.get(&key.to_ascii_lowercase()).copied())
    }

    /// Parses LiteLLM's `model_prices_and_context_window.json` into a table
    /// and its normalized map. Non-model entries (such as `sample_spec`) and
    /// entries without finite non-negative input and output prices are skipped.
    pub fn parse_litellm(bytes: &[u8]) -> Option<(Self, BTreeMap<String, ModelPrice>)> {
        let value: Value = serde_json::from_slice(bytes).ok()?;
        let obj = value.as_object()?;
        let models = extract_models(obj);
        if models.is_empty() {
            return None;
        }
        Some((Self::from_map(models.clone()), models))
    }

    /// Looks up a model's list price after safe name normalization (trimming,
    /// case-folding, dropping trailing `[1m]`-style bracketed suffixes, and
    /// matching bare keys first, then the agent's provider prefixes). Never
    /// guesses an unrelated model's price.
    #[cfg(test)]
    pub fn price(&self, model: &str) -> Option<ModelPrice> {
        self.price_for(None, model)
    }

    /// Whether `model` is known in the price list (as a bare key, under the
    /// agent's provider prefixes, or under any provider's `/<id>` key — even
    /// when multiple providers disagree on its price).
    pub fn knows_model(&self, agent: Option<&str>, model: &str) -> bool {
        let trimmed = model.trim();
        if trimmed.is_empty() {
            return false;
        }
        if self.get(trimmed).is_some() {
            return true;
        }
        let stripped = strip_bracket_suffix(trimmed);
        if stripped != trimmed && self.get(stripped).is_some() {
            return true;
        }
        let lower = stripped.to_ascii_lowercase();
        if let Some((prefix, rest)) = lower.split_once('/') {
            if matches!(
                prefix,
                "anthropic" | "openai" | "gemini" | "vertex_ai" | "google" | "models"
            ) && self.get(rest).is_some()
            {
                return true;
            }
            if let Some(a) = agent {
                for provider in agent_prefixes(a) {
                    if self.get(&format!("{provider}{rest}")).is_some() {
                        return true;
                    }
                }
            }
            if matches!(prefix, "google" | "models") {
                for provider in ["gemini/", "vertex_ai/"] {
                    if self.get(&format!("{provider}{rest}")).is_some() {
                        return true;
                    }
                }
            }
            if let Some((_, tail)) = lower.rsplit_once('/') {
                return self.get(tail).is_some() || self.by_suffix.contains_key(tail);
            }
            false
        } else {
            if let Some(a) = agent {
                for provider in agent_prefixes(a) {
                    if self.get(&format!("{provider}{lower}")).is_some() {
                        return true;
                    }
                }
            }
            self.by_suffix.contains_key(&lower)
        }
    }

    /// Looks up a model's list price for a specific agent: bare id first, then
    /// the agent's provider prefixes (Antigravity: `gemini/`, then
    /// `vertex_ai/`; Claude Code: `anthropic/`; Codex: `openai/`), then keys
    /// ending in `/<id>` across providers only when every such entry agrees on
    /// `(input, output, cache_read, cache_write)`.
    pub fn price_for(&self, agent: Option<&str>, model: &str) -> Option<ModelPrice> {
        let trimmed = model.trim();
        if trimmed.is_empty() {
            return None;
        }
        if let Some(p) = self.get(trimmed) {
            return Some(p);
        }
        let stripped = strip_bracket_suffix(trimmed);
        if stripped != trimmed
            && let Some(p) = self.get(stripped)
        {
            return Some(p);
        }
        let lower = stripped.to_ascii_lowercase();
        if let Some((prefix, rest)) = lower.split_once('/') {
            if matches!(
                prefix,
                "anthropic" | "openai" | "gemini" | "vertex_ai" | "google" | "models"
            ) && let Some(p) = self.get(rest)
            {
                return Some(p);
            }
            if let Some(a) = agent {
                for provider in agent_prefixes(a) {
                    if let Some(p) = self.get(&format!("{provider}{rest}")) {
                        return Some(p);
                    }
                }
            }
            if matches!(prefix, "google" | "models") {
                for provider in ["gemini/", "vertex_ai/"] {
                    if let Some(p) = self.get(&format!("{provider}{rest}")) {
                        return Some(p);
                    }
                }
            }
            if let Some((_, tail)) = lower.rsplit_once('/') {
                return self
                    .get(tail)
                    .or_else(|| self.by_suffix.get(tail).copied().flatten());
            }
            None
        } else {
            if let Some(a) = agent {
                for provider in agent_prefixes(a) {
                    if let Some(p) = self.get(&format!("{provider}{lower}")) {
                        return Some(p);
                    }
                }
            }
            self.by_suffix.get(&lower).copied().flatten()
        }
    }

    /// Computes API value at list prices for one model and token breakdown.
    /// `Tokens.reasoning` is the reasoning subset of `Tokens.output`, billed
    /// at `output_cost_per_reasoning_token` where the provider lists a
    /// separate rate and at `output_cost_per_token` otherwise.
    #[cfg(test)]
    pub fn value_usd(&self, model: &str, tokens: &Tokens) -> Option<f64> {
        self.value_usd_for(None, model, tokens)
    }

    /// Computes API value at list prices for one agent, model and token
    /// breakdown using [`Self::price_for`].
    pub fn value_usd_for(&self, agent: Option<&str>, model: &str, tokens: &Tokens) -> Option<f64> {
        let p = self.price_for(agent, model)?;
        let has_parts = tokens.input.is_some()
            || tokens.output.is_some()
            || tokens.cache_read.is_some()
            || tokens.cache_write.is_some()
            || tokens.reasoning.is_some();
        if !has_parts {
            return (tokens.total == 0).then_some(0.0);
        }
        let input = tokens.input.unwrap_or(0);
        let output = tokens.output.unwrap_or(0);
        let reasoning = tokens.reasoning.unwrap_or(0);
        let cache_read = tokens.cache_read.unwrap_or(0);
        let cache_write = tokens.cache_write.unwrap_or(0);

        let output_total = output.max(reasoning);
        let (plain_output, billed_reasoning) = match p.output_cost_per_reasoning_token {
            Some(_) => (output_total.saturating_sub(reasoning), reasoning),
            None => (output_total, 0),
        };
        let cache_read_rate = p
            .cache_read_input_token_cost
            .unwrap_or(p.input_cost_per_token);
        let cache_write_rate = p
            .cache_creation_input_token_cost
            .unwrap_or(p.input_cost_per_token);
        let reasoning_rate = p
            .output_cost_per_reasoning_token
            .unwrap_or(p.output_cost_per_token);

        let usd = (input as f64) * p.input_cost_per_token
            + (plain_output as f64) * p.output_cost_per_token
            + (billed_reasoning as f64) * reasoning_rate
            + (cache_read as f64) * cache_read_rate
            + (cache_write as f64) * cache_write_rate;
        usd.is_finite().then_some(usd)
    }

    /// Computes API value for a whole session across all its turns. Returns
    /// `None` if any counted turn lacks a model or uses an unpriced model.
    pub fn session_value_usd(&self, session: &UsageSession, turns: &[UsageTurn]) -> Option<f64> {
        if self.is_empty() {
            return None;
        }
        if turns.is_empty() {
            return match session.models.as_slice() {
                [model] => self.value_usd_for(Some(&session.agent), model, &session.tokens),
                _ => None,
            };
        }
        let mut sum = 0.0;
        let mut any = false;
        for t in turns {
            if t.tokens.total == 0 {
                continue;
            }
            let model = t.model.as_deref()?;
            sum += self.value_usd_for(Some(&session.agent), model, &t.tokens)?;
            any = true;
        }
        if !any {
            return match session.models.as_slice() {
                [model] => self.value_usd_for(Some(&session.agent), model, &session.tokens),
                _ => None,
            };
        }
        sum.is_finite().then_some(sum)
    }
}

fn same_rates(a: ModelPrice, b: ModelPrice) -> bool {
    a.input_cost_per_token == b.input_cost_per_token
        && a.output_cost_per_token == b.output_cost_per_token
        && a.cache_read_input_token_cost == b.cache_read_input_token_cost
        && a.cache_creation_input_token_cost == b.cache_creation_input_token_cost
}

fn agent_prefixes(agent: &str) -> &'static [&'static str] {
    match agent {
        "agy" => &["gemini/", "vertex_ai/"],
        "claude" => &["anthropic/"],
        "codex" => &["openai/"],
        _ => &[],
    }
}

fn non_neg(v: Option<&Value>) -> Option<f64> {
    let n = v?.as_f64()?;
    (n.is_finite() && n >= 0.0).then_some(n)
}

fn extract_models(obj: &serde_json::Map<String, Value>) -> BTreeMap<String, ModelPrice> {
    let mut models = BTreeMap::new();
    for (name, entry) in obj {
        if name == "sample_spec" {
            continue;
        }
        let Some(m) = entry.as_object() else {
            continue;
        };
        let (Some(input), Some(output)) = (
            non_neg(m.get("input_cost_per_token")),
            non_neg(m.get("output_cost_per_token")),
        ) else {
            continue;
        };
        models.insert(
            name.clone(),
            ModelPrice {
                input_cost_per_token: input,
                output_cost_per_token: output,
                cache_read_input_token_cost: non_neg(m.get("cache_read_input_token_cost")),
                cache_creation_input_token_cost: non_neg(m.get("cache_creation_input_token_cost")),
                output_cost_per_reasoning_token: non_neg(m.get("output_cost_per_reasoning_token")),
            },
        );
    }
    models
}

fn strip_bracket_suffix(model: &str) -> &str {
    let mut s = model.trim();
    while let Some(without_end) = s.strip_suffix(']') {
        let Some((head, _)) = without_end.rsplit_once('[') else {
            break;
        };
        let head = head.trim_end();
        if head.is_empty() {
            break;
        }
        s = head;
    }
    s
}

/// Loads `<data>/model-prices.json`, accepting either our compact cached form
/// (`{ fetched_at, models }`) or a raw LiteLLM JSON file.
pub fn load_cache(path: &Path) -> Option<(PriceTable, u64)> {
    let bytes = std::fs::read(path).ok()?;
    if let Ok(doc) = serde_json::from_slice::<CacheDoc>(&bytes) {
        let valid: BTreeMap<String, ModelPrice> = doc
            .models
            .into_iter()
            .filter(|(_, p)| {
                p.input_cost_per_token.is_finite()
                    && p.input_cost_per_token >= 0.0
                    && p.output_cost_per_token.is_finite()
                    && p.output_cost_per_token >= 0.0
            })
            .collect();
        if !valid.is_empty() {
            return Some((PriceTable::from_map(valid), doc.fetched_at));
        }
    }
    let (table, _) = PriceTable::parse_litellm(&bytes)?;
    let mtime = std::fs::metadata(path)
        .ok()
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_millis() as u64);
    Some((table, mtime))
}

fn write_cache(path: &Path, fetched_at: u64, models: BTreeMap<String, ModelPrice>) {
    let doc = CacheDoc { fetched_at, models };
    let Ok(bytes) = serde_json::to_vec(&doc) else {
        return;
    };
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let tmp = path.with_extension(format!("json.{}.tmp", std::process::id()));
    if std::fs::write(&tmp, bytes).is_ok() && std::fs::rename(&tmp, path).is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
}

/// Fetches the LiteLLM price list with a plain GET (no credentials or
/// user-identifying fields), parses it, and updates the on-disk cache.
fn fetch_and_cache(url: &str, cache_path: &Path, now: u64) -> Option<PriceTable> {
    let req = Request {
        url,
        key: None,
        body: Body::None,
        limit: TIMEOUT,
    };
    let answer = http::send_bounded(&req, MAX_BYTES, mpsc::channel()).ok()?;
    if answer.status != 200 {
        return None;
    }
    let (table, models) = PriceTable::parse_litellm(&answer.body)?;
    write_cache(cache_path, now, models);
    Some(table)
}

fn source_url(remote: bool) -> Option<String> {
    if remote {
        return None;
    }
    #[cfg(feature = "fixtures")]
    {
        std::env::var("ALIGN52_PRICES_URL")
            .ok()
            .filter(|s| !s.trim().is_empty())
    }
    #[cfg(not(feature = "fixtures"))]
    {
        Some(URL.to_owned())
    }
}

/// In-memory state of the model price list.
#[derive(Default)]
pub(crate) struct Prices {
    pub table: std::sync::Arc<PriceTable>,
    loaded: bool,
    fetching: bool,
    fetched_at: Option<u64>,
    attempted_at: Option<u64>,
}

/// Loads the cache on first use and triggers a background refresh when the
/// cache is missing or at least a day old.
pub(crate) fn load_or_refresh(core: &mut Core, force_retry: bool) {
    let cache_path = core.terminals.data().join(CACHE_FILE);
    if !core.usage.prices.loaded {
        core.usage.prices.loaded = true;
        if let Some((table, fetched_at)) = load_cache(&cache_path) {
            core.usage.prices.table = table.into();
            core.usage.prices.fetched_at = Some(fetched_at);
        }
    }
    if core.usage.prices.fetching {
        return;
    }
    let Some(url) = source_url(crate::secrets::remote()) else {
        return;
    };
    let now = core.seams.now().get();
    if core
        .usage
        .prices
        .fetched_at
        .is_some_and(|at| now.saturating_sub(at) < DAY_MS)
    {
        return;
    }
    if !force_retry
        && core
            .usage
            .prices
            .attempted_at
            .is_some_and(|at| now.saturating_sub(at) < RETRY_MS)
    {
        return;
    }
    core.usage.prices.fetching = true;
    core.usage.prices.attempted_at = Some(now);
    aside(
        core,
        move || fetch_and_cache(&url, &cache_path, now),
        move |core, got| {
            core.usage.prices.fetching = false;
            if let Some(Some(table)) = got {
                core.usage.prices.table = table.into();
                core.usage.prices.fetched_at = Some(now);
                super::changed(core);
            }
        },
    );
}

#[cfg(test)]
mod tests {
    use super::*;
    use align52_proto::{Known, Time};
    use serde_json::json;

    #[test]
    fn a_remote_service_has_no_price_download_source() {
        assert!(source_url(true).is_none());
    }

    fn sample_table() -> PriceTable {
        let doc = json!({
            "sample_spec": {
                "input_cost_per_token": 0.0,
                "output_cost_per_token": 0.0
            },
            "claude-opus-4-6": {
                "input_cost_per_token": 5e-6,
                "output_cost_per_token": 25e-6,
                "cache_read_input_token_cost": 0.5e-6,
                "cache_creation_input_token_cost": 6.25e-6
            },
            "openai/gpt-6.2-astra": {
                "input_cost_per_token": 2e-6,
                "output_cost_per_token": 10e-6,
                "cache_read_input_token_cost": 0.2e-6
            },
            "gemini/gemini-4-neon": {
                "input_cost_per_token": 1e-6,
                "output_cost_per_token": 4e-6,
                "cache_read_input_token_cost": 0.1e-6,
                "output_cost_per_reasoning_token": 8e-6
            },
            "embedding-only": {
                "input_cost_per_token": 1e-7
            }
        });
        PriceTable::parse_litellm(&serde_json::to_vec(&doc).unwrap())
            .unwrap()
            .0
    }

    #[test]
    fn normalizes_suffixes_and_provider_prefixes_without_guessing_unpriced_models() {
        let table = sample_table();
        assert!(table.price("sample_spec").is_none());
        assert!(table.price("embedding-only").is_none());
        assert!(table.price("claude-opus-4-6").is_some());
        assert_eq!(
            table.price("claude-opus-4-6[1m]"),
            table.price("claude-opus-4-6")
        );
        assert_eq!(
            table.price("anthropic/claude-opus-4-6[1m]"),
            table.price("claude-opus-4-6")
        );
        assert!(table.price("gpt-6.2-astra").is_some());
        assert!(table.price("gemini-4-neon").is_some());
        assert!(table.price("models/gemini-4-neon").is_some());
        assert!(table.price("google/gemini-4-neon").is_some());
        assert!(table.price("claude-opus-99-unpriced").is_none());
        assert!(table.price("claude-opus-99-unpriced[1m]").is_none());
        assert!(table.price("").is_none());
    }

    #[test]
    fn computes_value_for_all_token_parts_and_reasoning_without_double_counting() {
        let table = sample_table();
        let claude = Tokens {
            input: Some(1_000_000),
            output: Some(100_000),
            cache_read: Some(2_000_000),
            cache_write: Some(400_000),
            reasoning: None,
            total: 3_500_000,
        };
        // 5 + 2.5 + 1.0 + 2.5 = 11.0
        let usd = table.value_usd("claude-opus-4-6[1m]", &claude).unwrap();
        assert!((usd - 11.0).abs() < 1e-9, "got {usd}");

        // Codex bills reasoning tokens inside output at output_cost_per_token.
        let codex = Tokens {
            input: Some(500_000),
            output: Some(200_000),
            reasoning: Some(150_000),
            cache_read: Some(1_000_000),
            cache_write: Some(0),
            total: 1_700_000,
        };
        // 1.0 + 2.0 (not 3.5!) + 0.2 = 3.2
        let usd = table.value_usd("gpt-6.2-astra", &codex).unwrap();
        assert!((usd - 3.2).abs() < 1e-9, "got {usd}");

        // Model with distinct reasoning rate bills non-reasoning at output and reasoning at reasoning rate.
        let gemini = Tokens {
            input: Some(1_000_000),
            output: Some(200_000),
            reasoning: Some(100_000),
            cache_read: Some(1_000_000),
            cache_write: None,
            total: 2_200_000,
        };
        // 1.0 + 0.4 + 0.8 + 0.1 = 2.3
        let usd = table.value_usd("gemini-4-neon", &gemini).unwrap();
        assert!((usd - 2.3).abs() < 1e-9, "got {usd}");

        // Unpriced model or missing parts give None.
        assert_eq!(table.value_usd("unknown-model", &claude), None);
        let total_only = Tokens {
            total: 500,
            ..Tokens::default()
        };
        assert_eq!(table.value_usd("claude-opus-4-6", &total_only), None);
    }

    #[test]
    fn session_value_sums_priced_turns_and_returns_none_if_any_model_is_unpriced() {
        let table = sample_table();
        let make_turn = |model: Option<&str>, input: u64, output: u64| UsageTurn {
            time: Time::ZERO,
            end: Time::ZERO,
            model: model.map(str::to_owned),
            sub_agent: false,
            tokens: Tokens {
                input: Some(input),
                output: Some(output),
                total: input + output,
                ..Tokens::default()
            },
            writes: vec![],
        };
        let session = UsageSession {
            agent: "claude".into(),
            session: "s1".into(),
            terminal: None,
            folder: None,
            project: None,
            models: vec!["claude-opus-4-6".into(), "gpt-6.2-astra".into()],
            first: Time::ZERO,
            last: Time::ZERO,
            tokens: Tokens::default(),
            sub_agents: Tokens::default(),
            agent_cost_usd: None,
            value_usd: None,
            known: Known::Measured,
            note: None,
            unread: 0,
            read: Time::ZERO,
            turns: vec![],
            more_turns: 0,
            waits: vec![],
            worker: false,
        };
        let turns = vec![
            make_turn(Some("claude-opus-4-6[1m]"), 1_000_000, 0),
            make_turn(Some("gpt-6.2-astra"), 1_000_000, 0),
        ];
        // 5.0 + 2.0 = 7.0
        let usd = table.session_value_usd(&session, &turns).unwrap();
        assert!((usd - 7.0).abs() < 1e-9, "got {usd}");

        let mixed = vec![
            make_turn(Some("claude-opus-4-6"), 1_000_000, 0),
            make_turn(Some("unpriced-local"), 100, 0),
        ];
        assert_eq!(table.session_value_usd(&session, &mixed), None);
    }

    #[test]
    fn cache_round_trips_compact_and_raw_litellm_documents() {
        let dir = std::env::temp_dir().join(format!("tt-price-cache-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(CACHE_FILE);
        let raw = json!({
            "claude-opus-4-6": {
                "input_cost_per_token": 5e-6,
                "output_cost_per_token": 25e-6
            }
        });
        let (_, models) = PriceTable::parse_litellm(&serde_json::to_vec(&raw).unwrap()).unwrap();
        write_cache(&path, 1_796_000_000_000, models);
        let (loaded, fetched_at) = load_cache(&path).unwrap();
        assert_eq!(fetched_at, 1_796_000_000_000);
        assert!(loaded.price("claude-opus-4-6[1m]").is_some());

        // Raw LiteLLM JSON dropped directly in the cache path also loads.
        std::fs::write(&path, serde_json::to_vec(&raw).unwrap()).unwrap();
        let (loaded_raw, _) = load_cache(&path).unwrap();
        assert!(loaded_raw.price("claude-opus-4-6").is_some());
        assert!(URL.starts_with("https://raw.githubusercontent.com/BerriAI/litellm/"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn prices_look_up_bare_first_then_agent_provider_prefixes_from_real_cache_shape() {
        let dir = std::env::temp_dir().join(format!("tt-price-agent-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(CACHE_FILE);
        let cache = json!({
            "fetched_at": 1_796_000_000_000u64,
            "models": {
                "gemini/gemini-4-neon": {
                    "input_cost_per_token": 1e-6,
                    "output_cost_per_token": 4e-6
                },
                "vertex_ai/gemini-4-neon": {
                    "input_cost_per_token": 9e-6,
                    "output_cost_per_token": 9e-6
                },
                "vertex_ai/gemini-4-hydrogen": {
                    "input_cost_per_token": 1.5e-6,
                    "output_cost_per_token": 6e-6
                },
                "claude-opus-5-5": {
                    "input_cost_per_token": 5e-6,
                    "output_cost_per_token": 25e-6
                },
                "anthropic/claude-opus-5-5": {
                    "input_cost_per_token": 99e-6,
                    "output_cost_per_token": 99e-6
                },
                "anthropic/claude-sonnet-prefixed-only": {
                    "input_cost_per_token": 3e-6,
                    "output_cost_per_token": 15e-6
                },
                "gpt-6.2-astra": {
                    "input_cost_per_token": 2e-6,
                    "output_cost_per_token": 10e-6
                },
                "openai/gpt-6.2-astra": {
                    "input_cost_per_token": 88e-6,
                    "output_cost_per_token": 88e-6
                },
                "openai/gpt-prefixed-only": {
                    "input_cost_per_token": 4e-6,
                    "output_cost_per_token": 12e-6
                }
            }
        });
        std::fs::write(&path, serde_json::to_vec(&cache).unwrap()).unwrap();
        let (table, _) = load_cache(&path).unwrap();
        let _ = std::fs::remove_dir_all(&dir);

        // Antigravity: `gemini/` wins over `vertex_ai/`, falls back to `vertex_ai/`.
        assert_eq!(
            table
                .price_for(Some("agy"), "gemini-4-neon")
                .unwrap()
                .input_cost_per_token,
            1e-6
        );
        assert_eq!(
            table
                .price_for(Some("agy"), "gemini-4-hydrogen")
                .unwrap()
                .input_cost_per_token,
            1.5e-6
        );

        // Claude Code: bare key first, then `anthropic/`.
        assert_eq!(
            table
                .price_for(Some("claude"), "claude-opus-5-5")
                .unwrap()
                .input_cost_per_token,
            5e-6
        );
        assert_eq!(
            table
                .price_for(Some("claude"), "claude-sonnet-prefixed-only")
                .unwrap()
                .input_cost_per_token,
            3e-6
        );

        // Codex: bare key first, then `openai/`.
        assert_eq!(
            table
                .price_for(Some("codex"), "gpt-6.2-astra")
                .unwrap()
                .input_cost_per_token,
            2e-6
        );
        assert_eq!(
            table
                .price_for(Some("codex"), "gpt-prefixed-only")
                .unwrap()
                .input_cost_per_token,
            4e-6
        );

        // `codex-auto-review` and missing model stay unpriced.
        assert!(
            table
                .price_for(Some("codex"), "codex-auto-review")
                .is_none()
        );
        let no_model_session = UsageSession {
            agent: "agy".into(),
            session: "s-none".into(),
            terminal: None,
            folder: None,
            project: None,
            models: vec![],
            first: Time::ZERO,
            last: Time::ZERO,
            tokens: Tokens {
                input: Some(1_000),
                output: Some(500),
                total: 1_500,
                ..Tokens::default()
            },
            sub_agents: Tokens::default(),
            agent_cost_usd: None,
            value_usd: None,
            known: Known::Measured,
            note: None,
            unread: 0,
            read: Time::ZERO,
            turns: vec![],
            more_turns: 0,
            waits: vec![],
            worker: false,
        };
        let no_model_turn = UsageTurn {
            time: Time::ZERO,
            end: Time::ZERO,
            model: None,
            sub_agent: false,
            tokens: no_model_session.tokens.clone(),
            writes: vec![],
        };
        assert_eq!(
            table.session_value_usd(&no_model_session, &[no_model_turn]),
            None
        );
    }

    #[test]
    fn cross_provider_suffix_lookup_prices_when_entries_agree_and_returns_none_on_disagreement() {
        let doc = json!({
            "deepseek/deepseek-chat": {
                "input_cost_per_token": 0.28e-6,
                "output_cost_per_token": 0.42e-6,
                "cache_read_input_token_cost": 0.028e-6
            },
            "openrouter/deepseek/deepseek-chat": {
                "input_cost_per_token": 0.28e-6,
                "output_cost_per_token": 0.42e-6,
                "cache_read_input_token_cost": 0.028e-6
            },
            "dashscope/qwen3-coder-plus": {
                "input_cost_per_token": 1e-6,
                "output_cost_per_token": 5e-6
            },
            "dashscope/qwen3-max": {
                "input_cost_per_token": 1.2e-6,
                "output_cost_per_token": 6e-6
            },
            "deepseek/deepseek-disagree": {
                "input_cost_per_token": 0.5e-6,
                "output_cost_per_token": 2e-6,
                "cache_read_input_token_cost": 0.05e-6
            },
            "azure_ai/deepseek-disagree": {
                "input_cost_per_token": 0.6e-6,
                "output_cost_per_token": 2e-6,
                "cache_read_input_token_cost": 0.05e-6
            },
            "prov_a/cache-write-disagree": {
                "input_cost_per_token": 1e-6,
                "output_cost_per_token": 4e-6,
                "cache_creation_input_token_cost": 1.25e-6
            },
            "prov_b/cache-write-disagree": {
                "input_cost_per_token": 1e-6,
                "output_cost_per_token": 4e-6,
                "cache_creation_input_token_cost": 2.0e-6
            }
        });
        let (table, _) = PriceTable::parse_litellm(&serde_json::to_vec(&doc).unwrap()).unwrap();

        // Agreeing cross-provider entries price cleanly under Claude Code.
        let ds = table.price_for(Some("claude"), "deepseek-chat").unwrap();
        assert_eq!(ds.input_cost_per_token, 0.28e-6);
        assert_eq!(ds.output_cost_per_token, 0.42e-6);
        assert_eq!(ds.cache_read_input_token_cost, Some(0.028e-6));
        assert_eq!(
            table
                .price_for(Some("claude"), "qwen3-coder-plus")
                .unwrap()
                .input_cost_per_token,
            1e-6
        );
        assert_eq!(
            table
                .price_for(Some("claude"), "qwen3-max")
                .unwrap()
                .input_cost_per_token,
            1.2e-6
        );

        // Disagreeing cross-provider entries return None for price, while
        // `knows_model` still reports them as known models.
        assert!(
            table
                .price_for(Some("claude"), "deepseek-disagree")
                .is_none()
        );
        assert!(table.knows_model(Some("claude"), "deepseek-disagree"));
        assert!(
            table
                .price_for(Some("claude"), "cache-write-disagree")
                .is_none()
        );
        assert!(table.knows_model(Some("claude"), "cache-write-disagree"));
    }
}
