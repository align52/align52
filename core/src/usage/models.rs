//! Read-time model consolidation and statistics exclusions.
//!
//! Stored usage records keep the exact model ids each agent recorded. When
//! `usage.read` builds a view, models that carry a reasoning-effort ending
//! (such as Antigravity's `gemini-4-neon-xhigh` or
//! `gemini-4-hydrogen-tiered-high`) consolidate onto their base model id so
//! tokens, sessions, projects, and API value add up per model instead of
//! splitting by effort level.

use crate::serve::Core;
use crate::usage::prices::PriceTable;
use align52_proto::AgentChoices;
use std::collections::{HashMap, HashSet};

/// Standard effort-level words used only as a fallback when an agent's live
/// choices have not been read yet (never a model list).
const FALLBACK_EFFORT_WORDS: &[&str] = &[
    "minimal", "medium", "xhigh", "ultra", "high", "none", "low", "max", "off",
];

/// Excludes Codex's automatic approval reviewer from statistics: it decides
/// approvals, does no coding work, and does not draw from ChatGPT plans.
pub(crate) fn excluded_turn(agent: &str, model: Option<&str>) -> bool {
    agent == "codex" && model.is_some_and(|m| m.trim().eq_ignore_ascii_case("codex-auto-review"))
}

/// Rewrites `{base}|{old_model}@{part}` turn keys to carry the consolidated
/// `model` so parts of one turn that differed only in effort level merge into
/// a single turn and still match write joins.
pub(crate) fn rewrite_turn_key(key: &str, model: Option<&str>) -> String {
    let (head, part) = match key.rsplit_once('@') {
        Some((h, p)) => (h, Some(p)),
        None => (key, None),
    };
    let Some((base, _)) = head.rsplit_once('|') else {
        return key.to_owned();
    };
    match part {
        Some(p) => format!("{base}|{}@{p}", model.unwrap_or_default()),
        None => format!("{base}|{}", model.unwrap_or_default()),
    }
}

/// Per-agent model normalizer for a single `usage.read` snapshot.
pub(crate) struct ModelNormalizer {
    by_agent: HashMap<String, AgentModels>,
}

pub(super) type Choices = HashMap<String, (Option<AgentChoices>, Vec<String>)>;

pub(super) fn choices(core: &Core) -> Choices {
    core.listed_agent_ids()
        .into_iter()
        .map(|id| {
            let known = core.detected(&id).and_then(|h| h.choices.clone());
            let efforts = crate::agents::choices::effort_levels(core, &id);
            (id, (known, efforts))
        })
        .collect()
}

impl ModelNormalizer {
    /// Builds a normalizer from each agent's live choices (when read),
    /// recorded model ids in this read, and the cached price list.
    pub(crate) fn build(
        live: &Choices,
        recorded: &HashMap<String, Vec<String>>,
        prices: &PriceTable,
    ) -> Self {
        let mut agents: HashSet<String> = recorded.keys().cloned().collect();
        agents.extend(live.keys().cloned());
        let mut by_agent = HashMap::with_capacity(agents.len());
        for agent in agents {
            let choices = live.get(&agent).and_then(|(c, _)| c.as_ref());
            let extra_efforts = live.get(&agent).map_or(&[][..], |(_, e)| e.as_slice());
            let ids = recorded.get(&agent).map_or(&[][..], Vec::as_slice);
            by_agent.insert(
                agent.clone(),
                AgentModels::build(&agent, choices, extra_efforts, ids, prices),
            );
        }
        Self { by_agent }
    }

    /// Reduces `raw` to its base model id for `agent`.
    pub(crate) fn base(&self, agent: &str, raw: &str, prices: &PriceTable) -> String {
        match self.by_agent.get(agent) {
            Some(rules) => rules.base(raw, prices),
            None => raw.trim().to_owned(),
        }
    }

    /// Normalizes an optional model id.
    pub(crate) fn normalize_opt(
        &self,
        agent: &str,
        model: Option<&str>,
        prices: &PriceTable,
    ) -> Option<String> {
        model.map(|m| self.base(agent, m, prices))
    }

    /// Normalizes a session's model list: drops excluded models, reduces each
    /// remaining id to its base model, and deduplicates preserving order.
    pub(crate) fn normalize_list(
        &self,
        agent: &str,
        models: &[String],
        prices: &PriceTable,
    ) -> Vec<String> {
        let mut out: Vec<String> = Vec::with_capacity(models.len());
        for m in models {
            if excluded_turn(agent, Some(m)) {
                continue;
            }
            let base = self.base(agent, m, prices);
            if !base.is_empty() && !out.contains(&base) {
                out.push(base);
            }
        }
        out
    }
}

/// Consolidation rules for one agent.
struct AgentModels {
    agent: String,
    /// Base model ids from live `choices.models` (trusted as already-base ids
    /// only when `from_live_choices` is true).
    known_choice_ids: Vec<String>,
    /// Effort levels sorted longest-first for suffix stripping.
    efforts: Vec<String>,
    /// Lowercased stems that appeared with two or more effort-level variants
    /// among this agent's recorded ids (used to consolidate retired models
    /// whose base id is absent from both live choices and the price list).
    variant_stems: HashSet<String>,
    /// Whether `efforts` came from live `choices` rather than fallback.
    from_live_choices: bool,
}

impl AgentModels {
    fn build(
        agent: &str,
        choices: Option<&AgentChoices>,
        extra_efforts: &[String],
        recorded_ids: &[String],
        prices: &PriceTable,
    ) -> Self {
        let mut live_efforts: Vec<String> = Vec::new();
        let mut push_effort = |level: &str| {
            let level = level.trim();
            if !level.is_empty() && !live_efforts.iter().any(|e| e.eq_ignore_ascii_case(level)) {
                live_efforts.push(level.to_owned());
            }
        };
        for e in extra_efforts {
            push_effort(e);
        }
        if let Some(c) = choices {
            for e in &c.efforts {
                push_effort(e);
            }
            for m in &c.models {
                for e in &m.efforts {
                    push_effort(e);
                }
            }
            if let Some(e) = &c.default_effort {
                push_effort(e);
            }
        }
        if !live_efforts.is_empty() {
            live_efforts.sort_by_key(|e| std::cmp::Reverse(e.len()));
            let known_choice_ids: Vec<String> = choices
                .map(|c| c.models.iter().map(|m| m.id.clone()).collect())
                .unwrap_or_default();
            let mut by_stem: HashMap<String, HashSet<String>> = HashMap::new();
            for id in recorded_ids {
                let id = id.trim();
                if id.is_empty()
                    || known_choice_ids
                        .iter()
                        .any(|known| known.eq_ignore_ascii_case(id))
                    || prices.knows_model(Some(agent), id)
                {
                    continue;
                }
                if let Some((stem, eff)) = split_effort_owned(id, &live_efforts) {
                    by_stem
                        .entry(stem.to_ascii_lowercase())
                        .or_default()
                        .insert(eff.to_ascii_lowercase());
                }
            }
            let variant_stems: HashSet<String> = by_stem
                .into_iter()
                .filter(|(_, levels)| levels.len() >= 2)
                .map(|(stem, _)| stem)
                .collect();
            return Self {
                agent: agent.to_owned(),
                known_choice_ids,
                efforts: live_efforts,
                variant_stems,
                from_live_choices: true,
            };
        }

        // Choices have not been read (or yielded no effort levels): derive
        // effort endings from recorded ids (and any ungrouped choices ids)
        // that share a base stem with multiple standard effort-word endings.
        let mut by_stem: HashMap<String, HashSet<String>> = HashMap::new();
        let choice_ids = choices
            .into_iter()
            .flat_map(|c| c.models.iter().map(|m| m.id.as_str()));
        for id in recorded_ids.iter().map(String::as_str).chain(choice_ids) {
            let id = id.trim();
            if id.is_empty() || prices.knows_model(Some(agent), id) {
                continue;
            }
            let Some((stem, tail)) = id.rsplit_once('-') else {
                continue;
            };
            if stem.is_empty() {
                continue;
            }
            let tail_lower = tail.to_ascii_lowercase();
            if is_fallback_effort_word(&tail_lower) {
                by_stem
                    .entry(stem.to_ascii_lowercase())
                    .or_default()
                    .insert(tail_lower);
            }
        }
        let mut variant_stems: HashSet<String> = HashSet::new();
        let mut fallback_set: HashSet<String> = HashSet::new();
        for (stem, levels) in by_stem {
            if levels.len() >= 2 {
                variant_stems.insert(stem);
                fallback_set.extend(levels);
            }
        }
        let mut fallback: Vec<String> = fallback_set.into_iter().collect();
        fallback.sort_by_key(|e| std::cmp::Reverse(e.len()));

        Self {
            agent: agent.to_owned(),
            known_choice_ids: Vec::new(),
            efforts: fallback,
            variant_stems,
            from_live_choices: false,
        }
    }

    fn base(&self, raw: &str, prices: &PriceTable) -> String {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return trimmed.to_owned();
        }
        // Guard: never reduce an id that is itself a model known by the
        // agent's own list or by the price list (e.g. `qwen3-max`,
        // `deepseek-reasoner`, `gpt-oss-120b-high`, `claude-opus-5-5`).
        if self.from_live_choices
            && let Some(canonical) = self
                .known_choice_ids
                .iter()
                .find(|id| id.eq_ignore_ascii_case(trimmed))
        {
            return canonical.clone();
        }
        if prices.knows_model(Some(&self.agent), trimmed) {
            return trimmed.to_owned();
        }

        // Reduce only when the full id is unknown and the reduced id is known
        // (by the agent's choices, the price list, or sibling effort variants).
        if self.from_live_choices {
            if let Some(stripped) = strip_effort_owned(trimmed, &self.efforts) {
                if let Some(known) = self.longest_known_prefix(stripped, prices) {
                    return known.to_owned();
                }
                if self.variant_stems.contains(&stripped.to_ascii_lowercase()) {
                    return stripped.to_owned();
                }
            }
            return trimmed.to_owned();
        }

        // Fallback before live choices are read:
        // 1. Strip an effort word derived from sibling variants of this agent.
        if let Some(stripped) = strip_effort_owned(trimmed, &self.efforts) {
            return self
                .longest_known_prefix(stripped, prices)
                .unwrap_or(stripped)
                .to_owned();
        }
        // 2. For a single id without sibling variants yet, strip a standard
        //    effort word only when a `-`-separated prefix is known in prices.
        if let Some(stripped) = strip_effort_slice(trimmed, FALLBACK_EFFORT_WORDS)
            && let Some(known) = self.longest_known_prefix(stripped, prices)
        {
            return known.to_owned();
        }
        trimmed.to_owned()
    }

    /// Finds the longest `-`-separated prefix of `stripped` that is a model
    /// known by this agent's live choices list or the price list for this
    /// agent.
    fn longest_known_prefix<'a>(
        &'a self,
        stripped: &'a str,
        prices: &PriceTable,
    ) -> Option<&'a str> {
        let mut cur = stripped;
        loop {
            if self.from_live_choices
                && let Some(canonical) = self
                    .known_choice_ids
                    .iter()
                    .find(|id| id.eq_ignore_ascii_case(cur))
            {
                return Some(canonical.as_str());
            }
            if prices.knows_model(Some(&self.agent), cur) {
                return Some(cur);
            }
            match cur.rsplit_once('-') {
                Some((head, _)) if !head.is_empty() => cur = head,
                _ => return None,
            }
        }
    }
}

fn is_fallback_effort_word(word: &str) -> bool {
    FALLBACK_EFFORT_WORDS
        .iter()
        .any(|w| w.eq_ignore_ascii_case(word))
}

fn split_effort_owned<'a, 'b>(model: &'a str, efforts: &'b [String]) -> Option<(&'a str, &'b str)> {
    for eff in efforts {
        if let Some(base) = strip_one_effort(model, eff) {
            return Some((base, eff.as_str()));
        }
    }
    None
}

fn strip_effort_owned<'a>(model: &'a str, efforts: &[String]) -> Option<&'a str> {
    split_effort_owned(model, efforts).map(|(base, _)| base)
}

fn strip_effort_slice<'a>(model: &'a str, efforts: &[&str]) -> Option<&'a str> {
    for &eff in efforts {
        if let Some(base) = strip_one_effort(model, eff) {
            return Some(base);
        }
    }
    None
}

fn strip_one_effort<'a>(model: &'a str, eff: &str) -> Option<&'a str> {
    if eff.is_empty() || model.len() <= eff.len() + 1 {
        return None;
    }
    let split = model.len() - eff.len();
    if !model.is_char_boundary(split) {
        return None;
    }
    let (head, tail) = model.split_at(split);
    if !tail.eq_ignore_ascii_case(eff) {
        return None;
    }
    let base = head.strip_suffix('-')?;
    (!base.is_empty()).then_some(base)
}

#[cfg(test)]
mod tests {
    use super::*;
    use align52_proto::{ModelChoice, Time};
    use serde_json::json;

    fn real_cache_prices() -> PriceTable {
        use std::sync::atomic::{AtomicUsize, Ordering};
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        let dir = std::env::temp_dir().join(format!(
            "tt-models-prices-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(crate::usage::prices::CACHE_FILE);
        let cache = json!({
            "fetched_at": 1_796_000_000_000u64,
            "models": {
                "gemini/gemini-4-neon": {
                    "input_cost_per_token": 1e-6,
                    "output_cost_per_token": 4e-6,
                    "cache_read_input_token_cost": 0.1e-6
                },
                "vertex_ai/gemini-4-neon": {
                    "input_cost_per_token": 2e-6,
                    "output_cost_per_token": 8e-6
                },
                "vertex_ai/gemini-4-hydrogen": {
                    "input_cost_per_token": 1.5e-6,
                    "output_cost_per_token": 6e-6
                },
                "claude-opus-5-5": {
                    "input_cost_per_token": 5e-6,
                    "output_cost_per_token": 25e-6
                },
                "gpt-6.2-astra": {
                    "input_cost_per_token": 2e-6,
                    "output_cost_per_token": 10e-6
                },
                "gpt-5.1-codex-max": {
                    "input_cost_per_token": 3e-6,
                    "output_cost_per_token": 15e-6
                }
            }
        });
        std::fs::write(&path, serde_json::to_vec(&cache).unwrap()).unwrap();
        let (table, _) = crate::usage::prices::load_cache(&path).unwrap();
        let _ = std::fs::remove_dir_all(&dir);
        table
    }

    fn agy_choices() -> AgentChoices {
        AgentChoices {
            models: vec![
                ModelChoice {
                    id: "gemini-4-neon".into(),
                    label: "Gemini 4 Neon".into(),
                    efforts: vec!["low".into(), "medium".into(), "high".into(), "xhigh".into()],
                    more: false,
                },
                ModelChoice {
                    id: "gemini-4-carbon".into(),
                    label: "Gemini 4 Carbon".into(),
                    efforts: vec!["low".into(), "medium".into(), "high".into()],
                    more: false,
                },
                ModelChoice {
                    id: "gemini-4-hydrogen".into(),
                    label: "Gemini 4 Hydrogen".into(),
                    efforts: vec!["low".into(), "medium".into(), "high".into(), "xhigh".into()],
                    more: false,
                },
                ModelChoice {
                    id: "gemini-pro-orchestrator-neon".into(),
                    label: "Orchestrator (Neon)".into(),
                    efforts: vec![],
                    more: false,
                },
            ],
            efforts: vec![],
            default_model: Some("gemini-4-neon".into()),
            default_effort: Some("xhigh".into()),
            read: Time::ZERO,
        }
    }

    #[test]
    fn live_choices_consolidate_effort_and_tiered_endings_and_preserve_base_models() {
        let prices = real_cache_prices();
        let choices = agy_choices();
        let extra = vec![
            "none".into(),
            "low".into(),
            "medium".into(),
            "high".into(),
            "xhigh".into(),
            "max".into(),
        ];
        let rules = AgentModels::build("agy", Some(&choices), &extra, &[], &prices);

        assert_eq!(rules.base("gemini-4-neon-medium", &prices), "gemini-4-neon");
        assert_eq!(rules.base("gemini-4-neon-xhigh", &prices), "gemini-4-neon");
        assert_eq!(rules.base("gemini-4-neon-high", &prices), "gemini-4-neon");
        assert_eq!(
            rules.base("gemini-4-carbon-high", &prices),
            "gemini-4-carbon"
        );
        // Historical level from `--help` even if no current model offers `max`.
        assert_eq!(rules.base("gemini-4-neon-max", &prices), "gemini-4-neon");
        // Tiered variant reduces via longest `-`-separated prefix known by choices/prices.
        assert_eq!(
            rules.base("gemini-4-hydrogen-tiered-high", &prices),
            "gemini-4-hydrogen"
        );
        // Non-effort endings stay untouched.
        assert_eq!(
            rules.base("gemini-pro-orchestrator-neon", &prices),
            "gemini-pro-orchestrator-neon"
        );

        let codex_choices = AgentChoices {
            models: vec![
                ModelChoice {
                    id: "gpt-6.2-astra".into(),
                    label: "GPT-6.2-Astra".into(),
                    efforts: vec!["low".into(), "medium".into(), "high".into(), "max".into()],
                    more: false,
                },
                ModelChoice {
                    id: "gpt-5.1-codex-max".into(),
                    label: "GPT-5.1-Codex-Max".into(),
                    efforts: vec!["low".into(), "high".into()],
                    more: false,
                },
            ],
            efforts: vec![],
            default_model: None,
            default_effort: None,
            read: Time::ZERO,
        };
        let codex = AgentModels::build("codex", Some(&codex_choices), &[], &[], &prices);
        assert_eq!(
            codex.base("codex-auto-review", &prices),
            "codex-auto-review"
        );
        assert_eq!(
            codex.base("gpt-5.1-codex-max", &prices),
            "gpt-5.1-codex-max"
        );

        let claude = AgentModels::build("claude", None, &[], &[], &prices);
        assert_eq!(claude.base("claude-opus-5-5", &prices), "claude-opus-5-5");
    }

    #[test]
    fn fallback_without_choices_derives_variants_and_uses_price_prefixes() {
        let empty = PriceTable::default();
        let recorded: Vec<String> = [
            "gemini-4-neon-medium",
            "gemini-4-neon-xhigh",
            "gemini-4-neon-high",
            "gemini-4-carbon-high",
            "gemini-pro-orchestrator-neon",
            "gemini-pro-orchestrator-argon",
        ]
        .into_iter()
        .map(str::to_owned)
        .collect();
        let offline = AgentModels::build("agy", None, &[], &recorded, &empty);
        assert_eq!(
            offline.base("gemini-4-neon-medium", &empty),
            "gemini-4-neon"
        );
        assert_eq!(offline.base("gemini-4-neon-xhigh", &empty), "gemini-4-neon");
        assert_eq!(offline.base("gemini-4-neon-high", &empty), "gemini-4-neon");
        assert_eq!(
            offline.base("gemini-4-carbon-high", &empty),
            "gemini-4-carbon"
        );
        // Non-effort siblings (`neon` / `argon`) never collapse.
        assert_eq!(
            offline.base("gemini-pro-orchestrator-neon", &empty),
            "gemini-pro-orchestrator-neon"
        );
        assert_eq!(
            offline.base("gemini-pro-orchestrator-argon", &empty),
            "gemini-pro-orchestrator-argon"
        );

        // Even with a single recorded id and no choices yet, price-list prefix
        // reduces `-tiered-high` and `-xhigh` cleanly.
        let prices = real_cache_prices();
        let solo = AgentModels::build(
            "agy",
            None,
            &[],
            &["gemini-4-hydrogen-tiered-high".to_owned()],
            &prices,
        );
        assert_eq!(
            solo.base("gemini-4-hydrogen-tiered-high", &prices),
            "gemini-4-hydrogen"
        );
        assert_eq!(solo.base("gemini-4-neon-xhigh", &prices), "gemini-4-neon");

        // Codex/Claude ids without effort endings stay untouched even without choices.
        let codex_recorded = vec![
            "codex-auto-fast".to_owned(),
            "codex-auto-review".to_owned(),
            "gpt-5.1-codex-max".to_owned(),
        ];
        let codex = AgentModels::build("codex", None, &[], &codex_recorded, &prices);
        assert_eq!(codex.base("codex-auto-fast", &prices), "codex-auto-fast");
        assert_eq!(
            codex.base("codex-auto-review", &prices),
            "codex-auto-review"
        );
        assert_eq!(
            codex.base("gpt-5.1-codex-max", &prices),
            "gpt-5.1-codex-max"
        );
    }

    #[test]
    fn excludes_only_codex_auto_review_and_rewrites_turn_keys() {
        assert!(excluded_turn("codex", Some("codex-auto-review")));
        assert!(excluded_turn("codex", Some(" codex-auto-review ")));
        assert!(!excluded_turn("codex", Some("gpt-6.2-astra")));
        assert!(!excluded_turn("codex", None));
        assert!(!excluded_turn("claude", Some("codex-auto-review")));

        assert_eq!(
            rewrite_turn_key("p1|gemini-4-neon-xhigh@42", Some("gemini-4-neon")),
            "p1|gemini-4-neon@42"
        );
        assert_eq!(
            rewrite_turn_key(
                "sub:p1|gemini-4-hydrogen-tiered-high@7",
                Some("gemini-4-hydrogen")
            ),
            "sub:p1|gemini-4-hydrogen@7"
        );
        assert_eq!(rewrite_turn_key("plain-key", Some("m")), "plain-key");
    }

    #[test]
    fn guard_keeps_known_third_party_models_whole_even_when_ending_matches_effort() {
        let doc = json!({
            "dashscope/qwen3-max": {
                "input_cost_per_token": 1.2e-6,
                "output_cost_per_token": 6e-6
            },
            "deepseek/deepseek-reasoner": {
                "input_cost_per_token": 0.55e-6,
                "output_cost_per_token": 2.19e-6
            },
            "together_ai/gpt-oss-120b-high": {
                "input_cost_per_token": 0.15e-6,
                "output_cost_per_token": 0.6e-6
            },
            "prov_a/qwen3-max-split": {
                "input_cost_per_token": 1e-6,
                "output_cost_per_token": 5e-6
            },
            "prov_b/qwen3-max-split": {
                "input_cost_per_token": 2e-6,
                "output_cost_per_token": 5e-6
            }
        });
        let (prices, _) = PriceTable::parse_litellm(&serde_json::to_vec(&doc).unwrap()).unwrap();
        let claude_choices = AgentChoices {
            models: vec![ModelChoice {
                id: "claude-opus-5-5".into(),
                label: "Opus 5.5".into(),
                efforts: vec![
                    "low".into(),
                    "medium".into(),
                    "high".into(),
                    "xhigh".into(),
                    "max".into(),
                ],
                more: false,
            }],
            efforts: vec![],
            default_model: Some("claude-opus-5-5".into()),
            default_effort: Some("high".into()),
            read: Time::ZERO,
        };
        let claude = AgentModels::build("claude", Some(&claude_choices), &[], &[], &prices);
        // `qwen3-max` ends in Claude's effort level `"max"`, yet is a known
        // model in the price list and must stay whole.
        assert_eq!(claude.base("qwen3-max", &prices), "qwen3-max");
        assert_eq!(
            claude.base("deepseek-reasoner", &prices),
            "deepseek-reasoner"
        );
        // Even if `gpt-oss-120b` were in choices, a full id known by the price
        // list stays whole.
        let codex_choices = AgentChoices {
            models: vec![ModelChoice {
                id: "gpt-oss-120b".into(),
                label: "GPT-OSS-120B".into(),
                efforts: vec!["low".into(), "medium".into(), "high".into()],
                more: false,
            }],
            efforts: vec![],
            default_model: None,
            default_effort: None,
            read: Time::ZERO,
        };
        let codex = AgentModels::build("codex", Some(&codex_choices), &[], &[], &prices);
        assert_eq!(
            codex.base("gpt-oss-120b-high", &prices),
            "gpt-oss-120b-high"
        );
        // Even with an empty price list, an unknown id whose reduced form is
        // ALSO unknown must not be reduced.
        let empty = PriceTable::default();
        let claude_offline = AgentModels::build("claude", Some(&claude_choices), &[], &[], &empty);
        assert_eq!(claude_offline.base("qwen3-max", &empty), "qwen3-max");
        // Provider-disagreeing entry is still known by the price list and stays whole.
        let split_choices = AgentChoices {
            models: vec![ModelChoice {
                id: "qwen3".into(),
                label: "Qwen3".into(),
                efforts: vec!["max".into(), "split".into()],
                more: false,
            }],
            efforts: vec![],
            default_model: None,
            default_effort: None,
            read: Time::ZERO,
        };
        let split = AgentModels::build("claude", Some(&split_choices), &[], &[], &prices);
        assert_eq!(split.base("qwen3-max-split", &prices), "qwen3-max-split");
    }
}
