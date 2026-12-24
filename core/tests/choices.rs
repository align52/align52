//! Live reading, caching, validation, and launching of model and reasoning
//! effort choices for every agent adapter. All filesystem and command tests
//! run strictly inside temporary HOME directories with fake executables and
//! never read or touch the owner's real home or agent folders.

mod common;

use std::path::Path;

use align52_core::agents::choices::{
    parse_agy, parse_claude, parse_codex, parse_opencode, parse_opencode_config_model, parse_pi,
    read_claude_catalog, read_codex, read_with, validate_effort,
};
use align52_core::agents::{self, Run, Start};
use align52_proto::SessionId;
use common::*;
use serde_json::{Value, json};

const RUN: &str = "01930000-0000-7000-8000-0000000000aa";

fn fixture(name: &str) -> String {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures/choices")
        .join(name);
    std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()))
}

fn run<'a>(
    prompt: &'a str,
    model: Option<&'a str>,
    effort: Option<&'a str>,
    resume: Option<&'a str>,
) -> Run<'a> {
    Run {
        session: SessionId::try_from(RUN.parse::<align52_proto::Uuid>().unwrap()).unwrap(),
        cwd: Path::new("/tmp/project"),
        prompt,
        words: None,
        model,
        effort,
        resume,
        hook: Path::new("/opt/align52/align52"),
        home: Path::new("/data/agents/x"),
        allowed: &[],
        args: &[],
    }
}

#[test]
fn parses_every_agents_sample_fixtures() {
    let now = time(10_000);

    // Codex: visible models sorted by priority with picker display names, hidden omitted,
    // per-model efforts, toml default.
    let codex = parse_codex(
        &fixture("codex-models-cache.json"),
        Some(&fixture("codex-config.toml")),
        now,
    )
    .unwrap();
    let codex_pairs: Vec<(&str, &str)> = codex
        .models
        .iter()
        .map(|m| (m.id.as_str(), m.label.as_str()))
        .collect();
    assert_eq!(
        codex_pairs,
        [
            ("gpt-6.2-sol", "GPT-6.2-Sol"),
            ("gpt-6.1-terra", "GPT-6.1 Terra"),
            ("gpt-6-luna", "GPT-6-Luna"),
        ]
    );
    assert!(codex.models.iter().all(|m| !m.more));
    assert_eq!(
        codex.models[0].efforts,
        ["low", "medium", "high", "xhigh", "max", "ultra"]
    );
    assert_eq!(
        codex.models[2].efforts,
        ["low", "medium", "high", "xhigh", "max"]
    );
    assert!(codex.efforts.is_empty());
    assert_eq!(codex.default_model.as_deref(), Some("gpt-6.2-sol"));
    assert_eq!(codex.default_effort.as_deref(), Some("high"));

    // Claude Code: model catalog cache in exact catalog order, main vs overflow (`more`),
    // per-model effort_options, thinking.type == "none" -> no efforts, state.model +
    // thinking_by_model default effort.
    let claude = parse_claude(
        &fixture("claude-model-catalog-cc.json"),
        Some(&fixture("claude-help.txt")),
        now,
    )
    .unwrap();
    let claude_rows: Vec<(&str, &str, bool)> = claude
        .models
        .iter()
        .map(|m| (m.id.as_str(), m.label.as_str(), m.more))
        .collect();
    assert_eq!(
        claude_rows,
        [
            ("claude-opus-5-5", "Opus 5.5", false),
            ("claude-fable-5-2", "Fable 5.2", false),
            ("claude-sonnet-5-5", "Sonnet 5.5", false),
            ("claude-haiku-5-5", "Haiku 5.5", false),
            ("claude-haiku-4-5-20251001", "Haiku 4.5", true),
            ("claude-opus-4-6", "Opus 4.6", true),
            ("claude-mythos-5-2", "Mythos 5.2", true),
        ]
    );
    assert_eq!(
        claude.models[0].efforts,
        ["low", "medium", "high", "xhigh", "max"]
    );
    assert!(claude.models[4].efforts.is_empty());
    assert_eq!(claude.models[5].efforts, ["low", "medium", "high", "max"]);
    assert_eq!(
        claude.models[6].efforts,
        ["low", "medium", "high", "xhigh", "max"]
    );
    assert!(claude.efforts.is_empty());
    assert_eq!(claude.default_model.as_deref(), Some("claude-mythos-5-2"));
    assert_eq!(claude.default_effort.as_deref(), Some("high"));

    // Wire encoding: `more` is omitted on main models and present (`true`) on overflow models.
    let wire = serde_json::to_value(&claude).unwrap();
    assert!(wire["models"][0].get("more").is_none(), "{wire}");
    assert_eq!(wire["models"][4]["more"], json!(true));
    assert_eq!(wire["models"][6]["more"], json!(true));

    // Antigravity: grouped by base model with canonical effort order, Orchestrators ungrouped,
    // label default mapped back to base id + effort.
    let agy = parse_agy(
        &fixture("agy-models.txt"),
        Some(&fixture("agy-help.txt")),
        Some(&fixture("agy-settings.json")),
        now,
    )
    .unwrap();
    assert_eq!(agy.models.len(), 6);
    assert_eq!(agy.models[0].id, "gemini-4-neon");
    assert_eq!(agy.models[0].label, "Gemini 4 Neon");
    assert_eq!(agy.models[0].efforts, ["low", "medium", "high", "xhigh"]);
    assert_eq!(agy.models[1].id, "gemini-4-carbon");
    assert_eq!(agy.models[1].efforts, ["low", "medium", "high"]);
    assert_eq!(agy.models[2].id, "gemini-4-hydrogen");
    assert_eq!(agy.models[2].efforts, ["low", "medium", "high", "xhigh"]);
    assert_eq!(agy.models[3].id, "gemini-pro-orchestrator-neon");
    assert_eq!(agy.models[3].label, "Orchestrator (Neon)");
    assert!(agy.models[3].efforts.is_empty());
    assert_eq!(agy.models[4].id, "gemini-pro-orchestrator");
    assert!(agy.models[4].efforts.is_empty());
    assert_eq!(agy.models[5].id, "gemini-pro-orchestrator-argon");
    assert!(agy.models[5].efforts.is_empty());
    assert!(agy.efforts.is_empty());
    assert_eq!(agy.default_model.as_deref(), Some("gemini-4-neon"));
    assert_eq!(agy.default_effort.as_deref(), Some("xhigh"));

    // OpenCode: provider/model ids including nested slash, no efforts, default from opencode.json.
    let oc_cfg = parse_opencode_config_model(&fixture("opencode-config.json"), false);
    let opencode = parse_opencode(
        &fixture("opencode-models.txt"),
        oc_cfg.as_deref(),
        Some(&fixture("opencode-model-state.json")),
        now,
    )
    .unwrap();
    assert_eq!(opencode.models.len(), 5);
    assert_eq!(opencode.models[1].id, "iu/gdpr.deepseek-ai/DeepSeek-V3.2");
    assert!(opencode.efforts.is_empty());
    assert!(opencode.models.iter().all(|m| m.efforts.is_empty()));
    assert_eq!(
        opencode.default_model.as_deref(),
        Some("opencode/x-preview-f-free")
    );
    assert_eq!(opencode.default_effort, None);

    // Pi: table rows with thinking yes/no mapped to per-model efforts from --help.
    let pi = parse_pi(
        &fixture("pi-models.txt"),
        Some(&fixture("pi-help.txt")),
        None,
        now,
    )
    .unwrap();
    assert_eq!(pi.models.len(), 3);
    assert_eq!(pi.models[0].id, "deepseek/deepseek-flash");
    assert_eq!(
        pi.models[0].efforts,
        ["off", "minimal", "low", "medium", "high", "xhigh"]
    );
    assert_eq!(pi.models[1].id, "deepseek/deepseek-v4-pro");
    assert_eq!(
        pi.models[1].efforts,
        ["off", "minimal", "low", "medium", "high", "xhigh"]
    );
    assert_eq!(pi.models[2].id, "openai/gpt-plain");
    assert!(pi.models[2].efforts.is_empty());
    assert!(pi.efforts.is_empty());
}

#[test]
fn missing_or_empty_sources_yield_none() {
    let dir = Folder::new("ch-empty");
    let now = time(10_000);
    // Empty temp home: codex and claude catalog files missing -> None.
    assert!(read_codex(&dir.0.join(".codex"), now).is_none());
    let catalog_dir = dir.0.join(".claude/cache/model-catalog");
    assert!(read_claude_catalog(&catalog_dir, None, now).is_none());
    // Non-`-cc.json` files (`-ccd.json`, `.badges.json`, `masked-ids.json`) are ignored -> None.
    std::fs::create_dir_all(&catalog_dir).unwrap();
    std::fs::write(
        catalog_dir.join("acct-ccd.json"),
        r#"{"fetchedAt":9999999999999,"catalog":{"surface":"ccd","config":{"id":"ccd","models":[{"id":"desktop-only","name":"Desktop"}]}}}"#,
    )
    .unwrap();
    std::fs::write(catalog_dir.join("acct-cc.badges.json"), "{}").unwrap();
    std::fs::write(catalog_dir.join("masked-ids.json"), "{}").unwrap();
    assert!(read_claude_catalog(&catalog_dir, None, now).is_none());

    // When multiple `*-cc.json` files exist, the newest wins.
    std::fs::write(
        catalog_dir.join("old-cc.json"),
        r#"{"fetchedAt":1000,"catalog":{"surface":"cc","config":{"id":"cc","models":[{"id":"claude-old","name":"Old"}]}}}"#,
    )
    .unwrap();
    std::fs::write(
        catalog_dir.join("new-cc.json"),
        fixture("claude-model-catalog-cc.json"),
    )
    .unwrap();
    let newest = read_claude_catalog(&catalog_dir, None, now).unwrap();
    assert_eq!(newest.models[0].id, "claude-opus-5-5");

    // Missing executable / empty home -> None for every agent.
    let empty_home = dir.0.join("empty-home");
    let missing = Start {
        program: dir.0.join("does-not-exist"),
        head: vec![],
        theirs: false,
    };
    for id in ["codex", "claude", "agy", "opencode", "pi"] {
        assert!(read_with(id, &missing, &empty_home, now).is_none(), "{id}");
    }
    // Signed-out / error outputs -> None.
    assert!(parse_claude("", None, now).is_none());
    assert!(
        parse_agy(
            "Please sign in to view available models.\n",
            None,
            None,
            now
        )
        .is_none()
    );
    assert!(parse_opencode("", None, None, now).is_none());
    assert!(parse_pi("No models available. Use /login\n", None, None, now).is_none());
}

#[test]
fn launch_argv_and_env_pass_model_and_effort_for_each_agent_and_keep_resume_unchanged() {
    // Codex: --model <slug> and -c model_reasoning_effort=<level>.
    let codex = agents::find("codex").unwrap();
    let argv = codex.launch(&run("Fix it", Some("gpt-6.2-sol"), Some("high"), None));
    assert!(
        argv.windows(2).any(|w| w == ["--model", "gpt-6.2-sol"]),
        "{argv:?}"
    );
    assert!(
        argv.windows(2)
            .any(|w| w == ["-c", "model_reasoning_effort=high"]),
        "{argv:?}"
    );
    let resumed = codex.launch(&run(
        "Go on",
        Some("gpt-6.2-sol"),
        Some("high"),
        Some("t-1"),
    ));
    assert!(!resumed.contains(&"--model".to_owned()), "{resumed:?}");
    assert!(
        !resumed
            .iter()
            .any(|a| a.starts_with("model_reasoning_effort=")),
        "{resumed:?}"
    );
    assert_eq!(
        codex.resume_argv("t-1", Some("gpt-6.2-sol")),
        Some(vec!["codex".into(), "resume".into(), "t-1".into()])
    );

    // Claude Code: --model <id> and --effort <level>.
    let claude = agents::find("claude").unwrap();
    let argv = claude.launch(&run(
        "Fix it",
        Some("claude-mythos-5-2"),
        Some("high"),
        None,
    ));
    assert_eq!(
        &argv[..5],
        ["claude", "--model", "claude-mythos-5-2", "--effort", "high"]
    );
    let resumed = claude.launch(&run(
        "Go on",
        Some("claude-mythos-5-2"),
        Some("high"),
        Some("c-1"),
    ));
    assert!(!resumed.contains(&"--model".to_owned()), "{resumed:?}");
    assert!(!resumed.contains(&"--effort".to_owned()), "{resumed:?}");
    assert_eq!(
        claude.resume_argv("c-1", Some("claude-mythos-5-2")),
        Some(vec!["claude".into(), "--resume".into(), "c-1".into()])
    );

    // Antigravity: --model <id>-<effort>, no duplicate ending, --effort alone when no model,
    // and --model <id> --effort <level> via prepare when choices are agent-wide without endings.
    let agy = agents::find("agy").unwrap();
    let argv = agy.launch(&run("Fix it", Some("gemini-4-neon"), Some("xhigh"), None));
    assert_eq!(&argv[..3], ["agy", "--model", "gemini-4-neon-xhigh"]);
    assert!(!argv.contains(&"--effort".to_owned()), "{argv:?}");
    let dedup = agy.launch(&run(
        "Fix it",
        Some("gemini-4-neon-xhigh"),
        Some("xhigh"),
        None,
    ));
    assert_eq!(&dedup[..3], ["agy", "--model", "gemini-4-neon-xhigh"]);
    let effort_only = agy.launch(&run("Fix it", None, Some("high"), None));
    assert_eq!(&effort_only[..3], ["agy", "--effort", "high"]);
    let resumed = agy.launch(&run(
        "Go on",
        Some("gemini-4-neon-xhigh"),
        Some("xhigh"),
        Some("a-1"),
    ));
    assert_eq!(&resumed[..3], ["agy", "--model", "gemini-4-neon-xhigh"]);
    assert!(!resumed.contains(&"--effort".to_owned()), "{resumed:?}");
    assert_eq!(
        agy.resume_argv("a-1", Some("gemini-4-neon-xhigh")),
        Some(vec![
            "agy".into(),
            "--model".into(),
            "gemini-4-neon-xhigh".into(),
            "--conversation".into(),
            "a-1".into(),
        ])
    );

    // OpenCode: model via OPENCODE_CONFIG_CONTENT on new session, omitted on resume.
    let opencode = agents::find("opencode").unwrap();
    let oc_run = run("Fix it", Some("iu/gpt-4o"), None, None);
    let env = opencode.launch_environment(&oc_run);
    let server = env
        .iter()
        .find(|(k, _)| *k == "OPENCODE_CONFIG_CONTENT")
        .map(|(_, v)| v)
        .unwrap();
    let parsed: Value = serde_json::from_str(server).unwrap();
    assert_eq!(parsed["model"], json!("iu/gpt-4o"));
    assert!(parsed["plugins"].as_array().is_some_and(|p| !p.is_empty()));
    let oc_resume = run("Go on", Some("iu/gpt-4o"), None, Some("ses_1"));
    let resume_env = opencode.launch_environment(&oc_resume);
    let resume_server = resume_env
        .iter()
        .find(|(k, _)| *k == "OPENCODE_CONFIG_CONTENT")
        .map(|(_, v)| v)
        .unwrap();
    let resume_parsed: Value = serde_json::from_str(resume_server).unwrap();
    assert!(resume_parsed.get("model").is_none(), "{resume_parsed}");
    assert_eq!(
        opencode.resume_argv("ses_1", Some("iu/gpt-4o")),
        Some(vec!["opencode".into(), "--session".into(), "ses_1".into()])
    );

    // Pi: --model and --thinking on new session; --model only on resume.
    let pi = agents::find("pi").unwrap();
    let argv = pi.launch(&run(
        "Fix it",
        Some("deepseek/deepseek-flash"),
        Some("high"),
        None,
    ));
    assert_eq!(
        &argv[..5],
        [
            "pi",
            "--model",
            "deepseek/deepseek-flash",
            "--thinking",
            "high"
        ]
    );
    let resumed = pi.launch(&run(
        "Go on",
        Some("deepseek/deepseek-flash"),
        Some("high"),
        Some("p-1"),
    ));
    assert_eq!(&resumed[..3], ["pi", "--model", "deepseek/deepseek-flash"]);
    assert!(!resumed.contains(&"--thinking".to_owned()), "{resumed:?}");
    assert_eq!(
        pi.resume_argv("p-1", Some("deepseek/deepseek-flash")),
        Some(vec![
            "pi".into(),
            "--model".into(),
            "deepseek/deepseek-flash".into(),
            "--session".into(),
            "p-1".into(),
        ])
    );
}

#[test]
fn validation_refuses_an_effort_the_chosen_model_does_not_offer() {
    let now = time(10_000);
    let codex_choices = parse_codex(
        &fixture("codex-models-cache.json"),
        Some(&fixture("codex-config.toml")),
        now,
    )
    .unwrap();
    let agy_choices = parse_agy(
        &fixture("agy-models.txt"),
        Some(&fixture("agy-help.txt")),
        Some(&fixture("agy-settings.json")),
        now,
    )
    .unwrap();
    let claude_choices = parse_claude(
        &fixture("claude-model-catalog-cc.json"),
        Some(&fixture("claude-help.txt")),
        now,
    )
    .unwrap();
    let pi_choices = parse_pi(
        &fixture("pi-models.txt"),
        Some(&fixture("pi-help.txt")),
        None,
        now,
    )
    .unwrap();

    // Codex gpt-6-luna offers low..max, not ultra; gpt-6.2-sol offers ultra.
    let codex = agents::find("codex").unwrap();
    let err =
        validate_effort(codex, Some(&codex_choices), Some("gpt-6-luna"), "ultra").unwrap_err();
    assert!(err.contains("ultra") && err.contains("GPT-6-Luna"), "{err}");
    assert!(validate_effort(codex, Some(&codex_choices), Some("gpt-6.2-sol"), "ultra").is_ok());

    // Antigravity gemini-4-carbon offers low..high, not xhigh; Orchestrator offers none.
    let agy = agents::find("agy").unwrap();
    let err =
        validate_effort(agy, Some(&agy_choices), Some("gemini-4-carbon"), "xhigh").unwrap_err();
    assert!(
        err.contains("xhigh") && err.contains("Gemini 4 Carbon"),
        "{err}"
    );
    let err = validate_effort(
        agy,
        Some(&agy_choices),
        Some("gemini-pro-orchestrator-neon"),
        "high",
    )
    .unwrap_err();
    assert!(err.contains("does not offer effort"), "{err}");

    // Claude Opus 4.6 offers low..max without xhigh; Haiku 4.5 offers none; Mythos 5.2 offers xhigh.
    let claude = agents::find("claude").unwrap();
    let err = validate_effort(
        claude,
        Some(&claude_choices),
        Some("claude-opus-4-6"),
        "xhigh",
    )
    .unwrap_err();
    assert!(err.contains("xhigh") && err.contains("Opus 4.6"), "{err}");
    let err = validate_effort(
        claude,
        Some(&claude_choices),
        Some("claude-haiku-4-5-20251001"),
        "low",
    )
    .unwrap_err();
    assert!(err.contains("does not offer effort"), "{err}");
    assert!(
        validate_effort(
            claude,
            Some(&claude_choices),
            Some("claude-mythos-5-2"),
            "xhigh"
        )
        .is_ok()
    );

    // OpenCode refuses any effort even with no choices loaded.
    let opencode = agents::find("opencode").unwrap();
    let err = validate_effort(opencode, None, Some("iu/gpt-4o"), "high").unwrap_err();
    assert!(err.contains("OpenCode") && err.contains("effort"), "{err}");

    // Pi non-thinking model refuses effort, thinking model accepts it.
    let pi = agents::find("pi").unwrap();
    let err = validate_effort(pi, Some(&pi_choices), Some("openai/gpt-plain"), "high").unwrap_err();
    assert!(err.contains("does not offer effort"), "{err}");
    assert!(
        validate_effort(
            pi,
            Some(&pi_choices),
            Some("deepseek/deepseek-flash"),
            "high"
        )
        .is_ok()
    );
}

#[cfg(unix)]
fn write_fake_bin(bin_dir: &Path, name: &str, script: &str) {
    use std::os::unix::fs::PermissionsExt;
    std::fs::create_dir_all(bin_dir).unwrap();
    let path = bin_dir.join(name);
    std::fs::write(&path, format!("#!/bin/sh\n{script}\n")).unwrap();
    let mut perms = std::fs::metadata(&path).unwrap().permissions();
    perms.set_mode(0o755);
    std::fs::set_permissions(&path, perms).unwrap();
}

#[cfg(unix)]
fn populate_fake_home(home: &Path) {
    let bin = home.join(".local/bin");
    let fixtures_dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/choices");
    let f = |name: &str| fixtures_dir.join(name).to_string_lossy().into_owned();

    // Codex files + fake binary.
    std::fs::create_dir_all(home.join(".codex")).unwrap();
    std::fs::write(
        home.join(".codex/models_cache.json"),
        fixture("codex-models-cache.json"),
    )
    .unwrap();
    std::fs::write(
        home.join(".codex/config.toml"),
        fixture("codex-config.toml"),
    )
    .unwrap();
    write_fake_bin(
        &bin,
        "codex",
        r#"case "$1" in
  --version) echo "codex-cli 0.174.0" ;;
  login) echo "Logged in using ChatGPT" ;;
  *) exit 0 ;;
esac"#,
    );

    // Claude model catalog cache (`*-cc.json` + ignored `-ccd.json` / badges) + fake binary.
    let claude_catalog = home.join(".claude/cache/model-catalog");
    std::fs::create_dir_all(&claude_catalog).unwrap();
    std::fs::write(
        claude_catalog.join("acct-1234-cc.json"),
        fixture("claude-model-catalog-cc.json"),
    )
    .unwrap();
    std::fs::write(
        claude_catalog.join("acct-1234-ccd.json"),
        r#"{"fetchedAt":9999999999999,"catalog":{"surface":"ccd","config":{"id":"ccd","models":[{"id":"desktop-only","name":"Desktop"}]}}}"#,
    )
    .unwrap();
    std::fs::write(claude_catalog.join("acct-1234-cc.badges.json"), "{}").unwrap();
    write_fake_bin(
        &bin,
        "claude",
        &format!(
            r#"case "$1" in
  --version) echo "2.1.340 (Claude Code)" ;;
  auth) echo '{{"loggedIn":true,"email":"test@example.com"}}' ;;
  --help) cat '{}' ;;
  *) exit 0 ;;
esac"#,
            f("claude-help.txt")
        ),
    );

    // Antigravity files + fake binary.
    std::fs::create_dir_all(home.join(".gemini/antigravity-cli")).unwrap();
    std::fs::write(
        home.join(".gemini/antigravity-cli/settings.json"),
        fixture("agy-settings.json"),
    )
    .unwrap();
    write_fake_bin(
        &bin,
        "agy",
        &format!(
            r#"case "$1" in
  --version) echo "1.5.11" ;;
  models) cat '{}' ;;
  --help) cat '{}' ;;
  *) exit 0 ;;
esac"#,
            f("agy-models.txt"),
            f("agy-help.txt")
        ),
    );

    // OpenCode files + fake binary.
    std::fs::create_dir_all(home.join(".config/opencode")).unwrap();
    std::fs::create_dir_all(home.join(".local/state/opencode")).unwrap();
    std::fs::write(
        home.join(".config/opencode/opencode.json"),
        fixture("opencode-config.json"),
    )
    .unwrap();
    std::fs::write(
        home.join(".local/state/opencode/model.json"),
        fixture("opencode-model-state.json"),
    )
    .unwrap();
    write_fake_bin(
        &bin,
        "opencode",
        &format!(
            r#"case "$1" in
  --version) echo "opencode v2.5.0" ;;
  auth) echo '[]' ;;
  models) cat '{}' ;;
  *) exit 0 ;;
esac"#,
            f("opencode-models.txt")
        ),
    );

    // Pi fake binary (signed in).
    write_fake_bin(
        &bin,
        "pi",
        &format!(
            r#"case "$1" in
  --version) echo "1.5.2" ;;
  --help) cat '{}' ;;
  --offline) cat '{}' ;;
  --list-models) cat '{}' ;;
  *) exit 0 ;;
esac"#,
            f("pi-help.txt"),
            f("pi-models.txt"),
            f("pi-models.txt")
        ),
    );
}

#[cfg(unix)]
#[test]
fn reads_live_choices_from_temp_home_and_fake_executables() {
    use align52_proto::Time;

    let dir = Folder::new("ch-live");
    let home = dir.0.join("home");
    populate_fake_home(&home);
    let bin = home.join(".local/bin");
    let now = Time::new(50_000).unwrap();

    for (id, expected_count, expected_default) in [
        ("codex", 3, Some("gpt-6.2-sol")),
        ("claude", 7, Some("claude-mythos-5-2")),
        ("agy", 6, Some("gemini-4-neon")),
        ("opencode", 5, Some("opencode/x-preview-f-free")),
        ("pi", 3, None),
    ] {
        let start = Start {
            program: bin.join(id),
            head: vec![],
            theirs: false,
        };
        let choices = read_with(id, &start, &home, now)
            .unwrap_or_else(|| panic!("{id} choices should be Some"));
        assert_eq!(choices.models.len(), expected_count, "{id}");
        assert_eq!(choices.default_model.as_deref(), expected_default, "{id}");
    }

    // Missing Claude catalog returns None even when the claude binary works.
    let no_catalog_home = dir.0.join("no-catalog-home");
    let claude_start = Start {
        program: bin.join("claude"),
        head: vec![],
        theirs: false,
    };
    assert!(read_with("claude", &claude_start, &no_catalog_home, now).is_none());

    // Failing / signed-out fake executables return None without error.
    let fail_bin = dir.0.join("fail-bin");
    write_fake_bin(
        &fail_bin,
        "agy",
        "echo 'Please sign in to view available models.' >&2; exit 1",
    );
    write_fake_bin(&fail_bin, "pi", "echo 'No models available. Use /login'");
    for id in ["agy", "pi"] {
        let start = Start {
            program: fail_bin.join(id),
            head: vec![],
            theirs: false,
        };
        assert!(read_with(id, &start, &home, now).is_none(), "{id}");
    }
}

#[cfg(unix)]
#[test]
fn antigravity_detection_uses_login_status_even_when_it_prints_nothing() {
    use align52_proto::{DetectAgents, call};

    for (status, signed_in) in [(0, true), (1, false)] {
        let data = Folder::new("agy-status");
        let bin = data.0.join("home/.local/bin");
        write_fake_bin(
            &bin,
            "agy",
            &format!(
                r#"case "$*" in
  --version) echo "1.6.0" ;;
  "login --status") exit {status} ;;
  *) exit 2 ;;
esac"#
            ),
        );
        let core = Core::start_env(&data.0, &[], &[("PATH", bin.to_str().unwrap())]);
        let mut w = core.watch();
        w.ok::<call::AgentsDetect>(&DetectAgents {
            agents: Some(vec!["agy".into()]),
            unchecked: false,
        });
        w.until("Antigravity reported its sign-in", |m| {
            m.agents.get("agy").is_some_and(|a| a.signed_in.is_some())
        });
        assert_eq!(w.model.agents["agy"].signed_in, Some(signed_in));
    }
}

#[cfg(unix)]
#[test]
fn service_reads_choices_in_background_updates_client_caches_refreshes_and_refuses_bad_effort() {
    use align52_core::agents::choices::MAX_AGE_MS;
    use align52_proto::call;
    use align52_proto::{Capture, Code, DetectAgents, FixtureClock, Mode, ThoughtId};

    let data = Folder::new("ch-svc");
    let home = data.0.join("home");
    populate_fake_home(&home);
    let bin = home.join(".local/bin");
    let path = bin.to_string_lossy().into_owned();
    let core = Core::start_env(&data.0, &[], &[("PATH", &path)]);
    let mut w = core.watch();

    // Fix the service clock so we can verify the 10-minute cache TTL cleanly.
    let start_ms = 1_795_000_000_000u64;
    w.ok::<call::FixtureClock>(&FixtureClock {
        now: time(start_ms),
    });

    // Detect all 5 agents: choices arrive asynchronously via records.agents updates.
    let all = vec![
        "codex".into(),
        "claude".into(),
        "agy".into(),
        "opencode".into(),
        "pi".into(),
    ];
    w.ok::<call::AgentsDetect>(&DetectAgents {
        agents: Some(all.clone()),
        unchecked: false,
    });
    w.until(
        "choices updates reach subscribed client for all 5 agents",
        |m| {
            all.iter()
                .all(|id| m.agents.get(id).and_then(|a| a.choices.as_ref()).is_some())
        },
    );

    let codex_choices = w.model.agents["codex"].choices.clone().unwrap();
    assert_eq!(codex_choices.models[0].id, "gpt-6.2-sol");
    assert_eq!(codex_choices.models[1].label, "GPT-6.1 Terra");
    assert_eq!(codex_choices.default_effort.as_deref(), Some("high"));
    assert_eq!(codex_choices.read, time(start_ms));

    let claude_choices = w.model.agents["claude"].choices.clone().unwrap();
    assert_eq!(claude_choices.models[0].id, "claude-opus-5-5");
    assert!(!claude_choices.models[0].more);
    assert_eq!(claude_choices.models[6].id, "claude-mythos-5-2");
    assert!(claude_choices.models[6].more);
    assert_eq!(
        claude_choices.default_model.as_deref(),
        Some("claude-mythos-5-2")
    );
    assert_eq!(claude_choices.default_effort.as_deref(), Some("high"));

    let agy_choices = w.model.agents["agy"].choices.clone().unwrap();
    assert_eq!(agy_choices.default_model.as_deref(), Some("gemini-4-neon"));
    assert_eq!(agy_choices.default_effort.as_deref(), Some("xhigh"));

    let oc_choices = w.model.agents["opencode"].choices.clone().unwrap();
    assert!(oc_choices.efforts.is_empty());

    // Claude Opus 4.6 refuses xhigh and Haiku 4.5 refuses any effort on thought.capture.
    let claude_bad = Capture {
        agent: Some("claude".into()),
        model: Some("claude-opus-4-6".into()),
        effort: Some("xhigh".into()),
        mode: Some(Mode::Note),
        ..typed(ThoughtId::mint(), "opus 4.6 xhigh")
    };
    let err = w.call::<call::ThoughtCapture>(&claude_bad).unwrap_err();
    assert_eq!(err.code, Code::Invalid);
    assert!(err.message.contains("Opus 4.6"), "{}", err.message);

    // Wrong effort is refused on thought.capture with Code::Invalid and leaves no thought behind.
    let bad_id = ThoughtId::mint();
    let bad = Capture {
        agent: Some("codex".into()),
        model: Some("gpt-6-luna".into()),
        effort: Some("ultra".into()),
        mode: Some(Mode::Note),
        ..typed(bad_id, "too much effort")
    };
    let err = w.call::<call::ThoughtCapture>(&bad).unwrap_err();
    assert_eq!(err.code, Code::Invalid);
    assert!(err.message.contains("ultra"), "{}", err.message);
    w.sync();
    assert!(!w.model.thoughts.contains_key(&bad_id));

    // OpenCode refuses any effort on thought.capture.
    let oc_bad = Capture {
        agent: Some("opencode".into()),
        model: Some("iu/gpt-4o".into()),
        effort: Some("high".into()),
        mode: Some(Mode::Note),
        ..typed(ThoughtId::mint(), "opencode effort")
    };
    let err = w.call::<call::ThoughtCapture>(&oc_bad).unwrap_err();
    assert_eq!(err.code, Code::Invalid);
    assert!(err.message.contains("OpenCode"), "{}", err.message);

    // Valid model + effort is accepted and stored on the thought.
    let ok_id = ThoughtId::mint();
    let ok = Capture {
        agent: Some("codex".into()),
        model: Some("gpt-6.2-sol".into()),
        effort: Some("ultra".into()),
        mode: Some(Mode::Note),
        ..typed(ok_id, "just right")
    };
    w.ok::<call::ThoughtCapture>(&ok);
    let t = w.model.thought(ok_id);
    assert_eq!(t.model.as_deref(), Some("gpt-6.2-sol"));
    assert_eq!(t.effort.as_deref(), Some("ultra"));

    // Modify config.toml within 10 minutes: unchecked detect keeps cached choices.
    std::fs::write(
        home.join(".codex/config.toml"),
        "model = \"gpt-6.2-sol\"\nmodel_reasoning_effort = \"xhigh\"\n",
    )
    .unwrap();
    w.ok::<call::FixtureClock>(&FixtureClock {
        now: time(start_ms + 60_000),
    });
    w.ok::<call::AgentsDetect>(&DetectAgents {
        agents: Some(vec!["codex".into()]),
        unchecked: true,
    });
    w.sync();
    assert_eq!(
        w.model.agents["codex"]
            .choices
            .as_ref()
            .and_then(|c| c.default_effort.as_deref()),
        Some("high"),
        "cached choices stay fresh within 10 minutes"
    );

    // Advance past 10 minutes: unchecked detect refreshes stale choices.
    let aged_ms = start_ms + MAX_AGE_MS + 1_000;
    w.ok::<call::FixtureClock>(&FixtureClock { now: time(aged_ms) });
    w.ok::<call::AgentsDetect>(&DetectAgents {
        agents: Some(vec!["codex".into()]),
        unchecked: true,
    });
    w.until("stale codex choices refresh after 10 minutes", |m| {
        m.agents["codex"]
            .choices
            .as_ref()
            .and_then(|c| c.default_effort.as_deref())
            == Some("xhigh")
    });
    assert_eq!(
        w.model.agents["codex"].choices.as_ref().unwrap().read,
        time(aged_ms)
    );

    // Explicit re-detect (unchecked: false) refreshes immediately even within 10 minutes.
    std::fs::write(
        home.join(".codex/config.toml"),
        "model = \"gpt-6.2-sol\"\nmodel_reasoning_effort = \"low\"\n",
    )
    .unwrap();
    w.ok::<call::AgentsDetect>(&DetectAgents {
        agents: Some(vec!["codex".into()]),
        unchecked: false,
    });
    w.until(
        "explicit re-detect refreshes codex choices immediately",
        |m| {
            m.agents["codex"]
                .choices
                .as_ref()
                .and_then(|c| c.default_effort.as_deref())
                == Some("low")
        },
    );

    // Removing the source file and re-detecting clears choices to None without error.
    std::fs::remove_file(home.join(".codex/models_cache.json")).unwrap();
    w.ok::<call::AgentsDetect>(&DetectAgents {
        agents: Some(vec!["codex".into()]),
        unchecked: false,
    });
    w.until("missing source clears choices to None", |m| {
        m.agents["codex"].choices.is_none()
    });
}
