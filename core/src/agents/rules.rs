//! What the shim (design §4) knows about each agent a person may type in a
//! Align52 shell: when to step aside, and which approval policy to add.
//! The rules are those of `scripts/align52_shell.py`, carried over as they
//! were. The adapters keep their own and add the same default policy to the
//! runs the core launches. Only an agent with an adapter has a shim: one
//! without runs as typed, with no shim on its way; its adapter brings its
//! rules when it is built.

use std::ffi::OsStr;
use std::path::Path;

/// What `scripts/align52_shell.py` knew about one agent.
pub struct Rules {
    pub agent: &'static str,
    /// Subcommands that run without a session.
    pub passthrough: &'static [&'static str],
    /// Flags, besides [`NONINTERACTIVE`], that mean no one types to it; one
    /// ending in `=` is a prefix.
    pub noninteractive: &'static [&'static str],
    /// Flags and settings that state the person's own approval policy.
    pub policy: &'static [&'static str],
    /// The policy added when the person stated none.
    pub default: &'static [&'static str],
    /// Flags, and words, that set what a run Align52 starts sets itself: a
    /// session it names or continues, the file its hooks are in, where its
    /// task goes, its folder, its model. The person's command for the agent
    /// may not hold them (`agents::judge`); typed in a shell they are the
    /// person's own.
    pub taken: &'static [&'static str],
}

/// Every agent a shim is named after.
const RULES: &[&Rules] = &[
    &super::codex::RULES,
    &super::claude::RULES,
    &super::antigravity::RULES,
    &super::pi::RULES,
    &super::opencode::RULES,
    #[cfg(feature = "fixtures")]
    &FIXTURE,
];

#[cfg(feature = "fixtures")]
const FIXTURE: Rules = Rules {
    agent: crate::roles::fixture::AGENT,
    passthrough: &["help"],
    noninteractive: &[],
    policy: &["--approve", "--no-approve"],
    default: &["--approve"],
    taken: &["--hook"],
};

/// Flags after which no one types to any agent.
#[rustfmt::skip]
const NONINTERACTIVE: &[&str] = &[
    "-h", "--help", "-V", "--version", "--print", "--remote", "--remote=", "--json", "--rpc",
];

/// Options whose value is the next argument, of any agent.
#[rustfmt::skip]
const VALUE_OPTIONS: &[&str] = &[
    "-c", "--config", "-m", "--model", "-p", "--profile", "-s", "--sandbox", "-C", "--cd",
    "--add-dir", "-a", "--ask-for-approval", "--provider", "--api-key", "--permission-mode",
    "--settings", "--session-id", "--resume", "--agent", "--format", "--output-format",
    "--input-format", "-e", "--extension", "--thinking", "--remote", "--remote-auth-token-env",
    "--conversation", "--effort", "--mode", "--project", "--log-file", "--json-schema",
    "--print-timeout", "--prompt-interactive", "-i", "--session", "--fork", "--session-dir", "--name",
    "-n", "--models", "--tools", "-t", "--exclude-tools", "-xt", "--system-prompt",
    "--append-system-prompt", "--skill", "--prompt-template", "--theme", "--use-theme", "--tui-mode",
    "--server", "--prompt", "--log-level",
    "--plugin-dir", "--workspace", "-H", "--header", "--endpoint", "--worktree-base", "--log-dir",
    "--reasoning-effort", "--context", "--max-ai-credits", "--max-autopilot-continues", "--stream",
    "--usage-output-file", "--attachment", "--additional-mcp-config", "--disable-mcp-server",
    "--enable-mcp-server", "--extension-sdk-path", "--auto-tier", "--dynamic-retrieval",
    "--mcp-github-auth", "--add-github-mcp-tool", "--add-github-mcp-toolset",
];

/// The flag of `flags` that `arg` is, as a start typed in a shell is read:
/// the flag itself, or one ending in `=` that begins it, named without it.
fn typed(flags: &[&str], arg: &str) -> Option<String> {
    let named = |f: &&&str| arg == **f || (f.ends_with('=') && arg.starts_with(**f));
    flags
        .iter()
        .find(named)
        .map(|f| f.trim_end_matches('=').to_owned())
}

/// The flag of `flags` that `arg` gives, as the person's command for an
/// agent is judged when it is kept: as typed, and also a long flag with
/// `=value`, a short one with a value attached (`-C/tmp`, `-C=/tmp`) where
/// it takes one, and short flags given together (`-pc`) where each is one
/// of `known`, the agent's. Anything else is no flag of `flags`.
pub fn at_save(flags: &[&str], known: &[&str], arg: &str) -> Option<String> {
    let valued = |f: &&&str| {
        f.starts_with("--") && arg.strip_prefix(**f).is_some_and(|v| v.starts_with('='))
    };
    if let Some(flag) =
        typed(flags, arg).or_else(|| flags.iter().find(valued).map(|f| (*f).to_owned()))
    {
        return Some(flag);
    }
    let shorts = arg
        .strip_prefix('-')
        .filter(|s| s.len() > 1 && !s.starts_with('-'))?;
    let all: Vec<String> = shorts.chars().map(|c| format!("-{c}")).collect();
    if VALUE_OPTIONS.contains(&all[0].as_str()) {
        return flags.contains(&all[0].as_str()).then(|| all[0].clone());
    }
    let one = |f: &String| f.len() == 2 && known.contains(&f.as_str());
    match all.iter().all(one) {
        true => all.into_iter().find(|f| flags.contains(&f.as_str())),
        false => None,
    }
}

/// The short flags among `lists`, one letter each: the ones an agent is
/// known to have.
pub fn shorts<'a>(lists: &[&[&'a str]]) -> Vec<&'a str> {
    let short =
        |f: &&str| f.len() == 2 && f.starts_with('-') && f.as_bytes()[1].is_ascii_alphabetic();
    lists
        .iter()
        .flat_map(|list| list.iter().copied())
        .filter(short)
        .collect()
}

impl Rules {
    /// Whether a person will type to this run; the terminal is checked apart.
    pub fn interactive(&self, args: &[String]) -> bool {
        self.untyped(args, typed).is_none()
    }

    /// What in `args` makes a run nobody types to, with its flags read by
    /// `read`: a flag that says so, of any agent or of this one, or a
    /// subcommand that runs without a session as the first word that is no
    /// flag nor a flag's value.
    fn untyped(
        &self,
        args: &[String],
        read: impl Fn(&[&str], &str) -> Option<String>,
    ) -> Option<String> {
        let flagged = |a: &String| read(NONINTERACTIVE, a).or_else(|| read(self.noninteractive, a));
        if let Some(flag) = args.iter().find_map(flagged) {
            return Some(flag);
        }
        let mut args = args.iter();
        while let Some(arg) = args.next() {
            if arg == "--" {
                return None;
            }
            if VALUE_OPTIONS.contains(&arg.as_str()) {
                args.next();
            } else if !arg.starts_with('-') {
                return self
                    .passthrough
                    .contains(&arg.as_str())
                    .then(|| arg.clone());
            }
        }
        None
    }

    /// What in the person's own arguments of their command for this agent
    /// sets what a run Align52 starts sets itself, read as it is kept
    /// ([`at_save`]): what makes nobody type to it, or one of
    /// [`Rules::taken`]. A start typed in a shell is read as before.
    pub fn refused(&self, args: &[String]) -> Option<String> {
        let lists = [NONINTERACTIVE, self.noninteractive, self.policy, self.taken];
        let known = shorts(&lists);
        let read = |flags: &[&str], arg: &str| at_save(flags, &known, arg);
        let taken = |a: &String| read(self.taken, a);
        self.untyped(args, read)
            .or_else(|| args.iter().find_map(taken))
    }

    /// The default approval policy, unless the person stated one.
    pub fn approval(&self, args: &[String]) -> &'static [&'static str] {
        let own = args.iter().any(|arg| {
            let name = arg.split_once('=').map_or(arg.as_str(), |(name, _)| name);
            (self.policy.iter()).any(|p| *p == name || (p.ends_with('=') && arg.starts_with(p)))
        });
        if own { &[] } else { self.default }
    }

    /// Whether `args` already gives the agent a task prompt to begin working on.
    pub fn has_prompt(&self, args: &[String]) -> bool {
        const PROMPT_FLAGS: &[&str] = &["-i", "--prompt-interactive", "--interactive", "--prompt"];
        let mut i = 0;
        let mut saw_resume = false;
        while i < args.len() {
            let arg = &args[i];
            if arg == "--" {
                return args[i + 1..].iter().any(|a| !a.trim().is_empty());
            }
            if let Some((flag, val)) = arg.split_once('=') {
                if PROMPT_FLAGS.contains(&flag) && !val.trim().is_empty() {
                    return true;
                }
                i += 1;
                continue;
            }
            if PROMPT_FLAGS.contains(&arg.as_str()) {
                if args.get(i + 1).is_some_and(|v| !v.trim().is_empty()) {
                    return true;
                }
                i += 2;
                continue;
            }
            if arg.starts_with("--") {
                let next = args.get(i + 1);
                let takes = if arg == "--resume" {
                    next.is_some_and(|n| !n.starts_with('-'))
                } else {
                    takes_value(arg, next)
                };
                i += if takes { 2 } else { 1 };
                continue;
            }
            if arg.starts_with('-') && arg.as_bytes().get(1).is_some_and(u8::is_ascii) {
                let short = &arg[..2];
                if short == "-i" && arg.len() > 2 {
                    let val = arg[2..].strip_prefix('=').unwrap_or(&arg[2..]);
                    if !val.trim().is_empty() {
                        return true;
                    }
                    i += 1;
                    continue;
                }
                let next = args.get(i + 1);
                let takes = if self.agent == "claude" && short == "-c" {
                    false
                } else if short == "-r" {
                    arg.len() == 2 && next.is_some_and(|n| !n.starts_with('-'))
                } else {
                    arg.len() == 2 && takes_value(short, next)
                };
                i += if takes { 2 } else { 1 };
                continue;
            }
            if self.agent == "codex" && !saw_resume && arg == "resume" {
                saw_resume = true;
                let takes_id = args.get(i + 1).is_some_and(|n| !n.starts_with('-'));
                i += if takes_id { 2 } else { 1 };
                continue;
            }
            if !arg.trim().is_empty() {
                return true;
            }
            i += 1;
        }
        false
    }
}

/// The rules of the agent named `agent`, whether or not it runs here.
pub fn of(agent: &str) -> Option<&'static Rules> {
    RULES.iter().copied().find(|rules| rules.agent == agent)
}

/// The rules of the shim this program is, when it is named after an agent.
pub fn named(program: &OsStr) -> Option<&'static Rules> {
    let name = Path::new(program).file_stem()?.to_str()?;
    supported().find(|rules| rules.agent == name)
}

/// The rules of the agents that run on this system.
fn supported() -> impl Iterator<Item = &'static Rules> {
    let runs = |rules: &&Rules| super::find(rules.agent).is_some_and(|a| a.supported());
    RULES.iter().copied().filter(runs)
}

/// The agents a shim is named after.
pub fn shimmed() -> impl Iterator<Item = &'static str> {
    supported().map(|rules| rules.agent)
}

/// Canonical key for comparing an option in configured start arguments against
/// an option typed by hand, so typed options override configured ones.
fn option_key(flag: &str, value: Option<&str>) -> String {
    match flag {
        "-m" | "--model" => "--model".into(),
        "-c" | "--config" => match value.and_then(|v| v.split_once('=')) {
            Some((k, _)) if !k.is_empty() => format!("--config:{k}"),
            _ => "--config".into(),
        },
        "-p" | "--profile" => "--profile".into(),
        "-s" | "--sandbox" => "--sandbox".into(),
        "-C" | "--cd" => "--cd".into(),
        "-a" | "--ask-for-approval" => "--ask-for-approval".into(),
        "-i" | "--prompt-interactive" => "--prompt-interactive".into(),
        "-r" | "--resume" | "--conversation" => "--resume".into(),
        other => other.into(),
    }
}

fn takes_value(flag: &str, next: Option<&String>) -> bool {
    if flag == "--sandbox" {
        // Codex `--sandbox <mode>` takes a value; Antigravity `--sandbox` is a switch.
        return next.is_some_and(|n| !n.starts_with('-'));
    }
    (VALUE_OPTIONS.contains(&flag) || flag == "-r") && next.is_some()
}

enum ParsedArg<'a> {
    Option { key: String, tokens: &'a [String] },
    Other(&'a [String]),
}

fn parse_args(args: &[String]) -> Vec<ParsedArg<'_>> {
    let mut items = Vec::new();
    let mut i = 0;
    while i < args.len() {
        let arg = &args[i];
        if arg == "--" {
            items.push(ParsedArg::Other(&args[i..]));
            break;
        }
        if arg.starts_with("--") {
            if let Some((name, val)) = arg.split_once('=') {
                items.push(ParsedArg::Option {
                    key: option_key(name, Some(val)),
                    tokens: &args[i..i + 1],
                });
                i += 1;
            } else if takes_value(arg, args.get(i + 1)) {
                items.push(ParsedArg::Option {
                    key: option_key(arg, Some(&args[i + 1])),
                    tokens: &args[i..i + 2],
                });
                i += 2;
            } else {
                items.push(ParsedArg::Option {
                    key: option_key(arg, None),
                    tokens: &args[i..i + 1],
                });
                i += 1;
            }
        } else if arg.starts_with('-') && arg.as_bytes().get(1).is_some_and(u8::is_ascii) {
            let short = &arg[..2];
            if VALUE_OPTIONS.contains(&short) || short == "-r" {
                if arg.len() > 2 {
                    let val = arg[2..].strip_prefix('=').unwrap_or(&arg[2..]);
                    items.push(ParsedArg::Option {
                        key: option_key(short, Some(val)),
                        tokens: &args[i..i + 1],
                    });
                    i += 1;
                } else if let Some(next) = args.get(i + 1) {
                    items.push(ParsedArg::Option {
                        key: option_key(short, Some(next)),
                        tokens: &args[i..i + 2],
                    });
                    i += 2;
                } else {
                    items.push(ParsedArg::Option {
                        key: option_key(short, None),
                        tokens: &args[i..i + 1],
                    });
                    i += 1;
                }
            } else {
                items.push(ParsedArg::Option {
                    key: option_key(arg, None),
                    tokens: &args[i..i + 1],
                });
                i += 1;
            }
        } else {
            items.push(ParsedArg::Other(&args[i..i + 1]));
            i += 1;
        }
    }
    items
}

/// Configured start arguments that are not overridden by `typed`: where both
/// name the same option (before `--`), the typed argument wins and the
/// configured one is omitted.
pub fn merge_configured(configured: &[String], typed: &[String]) -> Vec<String> {
    if configured.is_empty() {
        return Vec::new();
    }
    let typed_keys: std::collections::HashSet<String> = parse_args(typed)
        .into_iter()
        .filter_map(|item| match item {
            ParsedArg::Option { key, .. } => Some(key),
            ParsedArg::Other(_) => None,
        })
        .collect();
    let mut out = Vec::new();
    for item in parse_args(configured) {
        match item {
            ParsedArg::Option { key, tokens } if typed_keys.contains(&key) => {
                let _ = tokens;
            }
            ParsedArg::Option { tokens, .. } | ParsedArg::Other(tokens) => {
                out.extend(tokens.iter().cloned());
            }
        }
    }
    out
}

/// Configured arguments merged with typed arguments: kept configured options
/// first, then all typed arguments verbatim.
pub fn merge_args(configured: &[String], typed: &[String]) -> Vec<String> {
    let mut out = merge_configured(configured, typed);
    out.extend(typed.iter().cloned());
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// An agent's rules, whether or not it runs on this system.
    fn rules(agent: &str) -> &'static Rules {
        // Cover the flags of every registered shell adapter.
        let all = RULES.iter().copied();
        all.into_iter().find(|r| r.agent == agent).unwrap()
    }

    fn words(args: &[&str]) -> Vec<String> {
        args.iter().map(|a| a.to_string()).collect()
    }

    #[test]
    fn who_types_follows_the_old_shell() {
        for (agent, args, typed) in [
            ("claude", &[][..], true),
            ("claude", &["fix", "the", "bug"], true),
            ("claude", &["-p", "hi"], false),
            ("claude", &["--print"], false),
            ("claude", &["--model", "opus", "mcp"], false),
            ("claude", &["--model", "mcp"], true),
            ("claude", &["--", "mcp"], true),
            ("claude", &["--resume", "abc"], true),
            ("claude", &["--remote=x"], false),
            ("codex", &["exec", "x"], false),
            ("codex", &["-c", "model=o3", "resume"], true),
            ("codex", &["-p", "work"], true),
            ("codex", &["--json"], false),
            ("agy", &[], true),
            ("agy", &["-i", "fix the bug"], true),
            ("agy", &["--conversation", "abc"], true),
            ("agy", &["-p", "hi"], false),
            ("agy", &["--prompt", "hi"], false),
            ("agy", &["models"], false),
            ("agy", &["--model", "gemini-4-carbon-low", "acp"], false),
            ("agy", &["--model", "models"], true),
            ("pi", &[], true),
            ("pi", &["fix the bug"], true),
            ("pi", &["--session", "abc", "go on"], true),
            (
                "pi",
                &[
                    "--model",
                    "deepseek/deepseek-flash",
                    "--tools",
                    "read,ls",
                    "list",
                ],
                false,
            ),
            ("pi", &["--name", "list"], true),
            ("pi", &["-p", "hi"], false),
            ("pi", &["--mode", "json", "hi"], false),
            ("pi", &["--list-models"], false),
            ("pi", &["-v"], false),
            ("pi", &["auth", "login", "deepseek"], false),
            ("pi", &["-e", "x.ts", "install", "npm:x"], false),
            ("pi", &["--", "update"], true),
            ("opencode", &[], true),
            ("opencode", &["--prompt", "fix the bug"], true),
            ("opencode", &["--session", "ses_1", "--standalone"], true),
            ("opencode", &["some/folder"], true),
            (
                "opencode",
                &["--server", "http://127.0.0.1:4096", "run", "hi"],
                false,
            ),
            ("opencode", &["run", "hi"], false),
            ("opencode", &["auth", "list"], false),
            ("opencode", &["--log-level", "debug", "serve"], false),
            ("opencode", &["mini"], false),
            ("opencode", &["-v"], false),
            ("opencode", &["--completions", "zsh"], false),
        ] {
            assert_eq!(
                rules(agent).interactive(&words(args)),
                typed,
                "{agent} {args:?}"
            );
        }
    }

    /// How a start typed in a shell was read at d4505ca, before the person's
    /// command for an agent was judged with flags given together.
    fn before(rules: &Rules, args: &[String]) -> bool {
        let flagged = |flags: &[&str], arg: &str| {
            (flags.iter()).any(|f| arg == *f || (f.ends_with('=') && arg.starts_with(f)))
        };
        if (args.iter()).any(|a| flagged(NONINTERACTIVE, a) || flagged(rules.noninteractive, a)) {
            return false;
        }
        let mut args = args.iter();
        while let Some(arg) = args.next() {
            if arg == "--" {
                return true;
            }
            if VALUE_OPTIONS.contains(&arg.as_str()) {
                args.next();
            } else if !arg.starts_with('-') {
                return !rules.passthrough.contains(&arg.as_str());
            }
        }
        true
    }

    #[test]
    fn a_start_typed_in_a_shell_is_read_as_it_was() {
        #[rustfmt::skip]
        let cases: &[&[&str]] = &[
            &["-dhooks"], &["-pc"], &["-cp"], &["-rabc"], &["-C/tmp/x"], &["-C=/tmp/x"], &["-p"],
            &["--print=x"], &["--remote=x"], &["-hV"], &["-Vh"], &["-ph"], &["e"], &["review"],
            &["--model", "opus", "mcp"], &["-c", "model=o3", "resume"], &["--", "-p"], &["-pwork"],
            &["--json"], &["--help"], &["-i", "fix the bug"], &["--prompt=hi"], &["-vfoo"],
        ];
        let all = RULES.iter().copied();
        for rules in all {
            for args in cases {
                let args = words(args);
                assert_eq!(
                    rules.interactive(&args),
                    before(rules, &args),
                    "{} {args:?}",
                    rules.agent
                );
            }
        }
    }

    #[test]
    fn has_prompt_distinguishes_bare_and_flag_starts_from_prompted_starts() {
        let s = |v: &[&str]| v.iter().map(|x| (*x).to_owned()).collect::<Vec<_>>();
        let codex = of("codex").unwrap();
        assert!(!codex.has_prompt(&s(&[])));
        assert!(!codex.has_prompt(&s(&[
            "--model",
            "gpt-5",
            "-c",
            "model_reasoning_effort=high"
        ])));
        assert!(!codex.has_prompt(&s(&["resume"])));
        assert!(!codex.has_prompt(&s(&["resume", "thr_123"])));
        assert!(!codex.has_prompt(&s(&["resume", "--last"])));
        assert!(codex.has_prompt(&s(&["hello"])));
        assert!(codex.has_prompt(&s(&["--", "hello"])));
        assert!(codex.has_prompt(&s(&["resume", "thr_123", "continue"])));
        assert!(codex.has_prompt(&s(&["resume", "--last", "continue"])));

        let claude = of("claude").unwrap();
        assert!(!claude.has_prompt(&s(&[])));
        assert!(!claude.has_prompt(&s(&["-c"])));
        assert!(!claude.has_prompt(&s(&["--resume", "sess-1"])));
        assert!(!claude.has_prompt(&s(&["--resume", "--model", "opus"])));
        assert!(claude.has_prompt(&s(&["-c", "fix the test"])));
        assert!(claude.has_prompt(&s(&["fix the test"])));

        let agy = of("agy").unwrap();
        assert!(!agy.has_prompt(&s(&["--mode", "auto"])));
        assert!(agy.has_prompt(&s(&["-i", "hello"])));
        assert!(agy.has_prompt(&s(&["--prompt-interactive=hello"])));

        let opencode = of("opencode").unwrap();
        assert!(!opencode.has_prompt(&s(&["--standalone"])));
        assert!(opencode.has_prompt(&s(&["--prompt=hello"])));
    }

    #[test]
    fn only_an_agent_with_an_adapter_has_a_shim() {
        assert!(named(OsStr::new("aider")).is_none());
        for agent in shimmed() {
            assert!(crate::agents::find(agent).is_some(), "{agent}");
        }
        // Nor has one that does not run on this system yet: typed there, it
        // runs as typed.
        for rules in RULES {
            let runs = crate::agents::find(rules.agent).unwrap().supported();
            assert_eq!(
                named(OsStr::new(rules.agent)).is_some(),
                runs,
                "{}",
                rules.agent
            );
        }
    }

    #[test]
    fn the_default_policy_is_added_only_without_ones_own() {
        for (agent, args, added) in [
            ("claude", &[][..], &["--dangerously-skip-permissions"][..]),
            ("claude", &["--permission-mode=plan"], &[]),
            ("claude", &["--dangerously-skip-permissions"], &[]),
            (
                "codex",
                &[],
                &["--dangerously-bypass-approvals-and-sandbox"],
            ),
            ("codex", &["-c", "approval_policy=never"], &[]),
            ("codex", &["--sandbox=read-only"], &[]),
            // Antigravity keeps the mode the person set: none is added.
            ("agy", &[], &["--dangerously-skip-permissions"]),
            ("agy", &["--mode", "plan"], &[]),
            // Pi asks for no approval: there is none to add.
            ("pi", &[], &[]),
            ("pi", &["--approve"], &[]),
            // OpenCode keeps the permissions the person configured.
            ("opencode", &[], &["--auto"]),
            ("opencode", &["--auto"], &[]),
        ] {
            assert_eq!(
                rules(agent).approval(&words(args)),
                added,
                "{agent} {args:?}"
            );
        }
    }

    #[test]
    fn antigravity_bare_is_interactive_and_subcommands_step_aside() {
        let agy = rules("agy");
        assert!(agy.interactive(&words(&[])));
        assert!(agy.interactive(&words(&["--mode", "plan"])));
        assert!(!agy.interactive(&words(&["login", "--no-browser"])));
        assert!(!agy.interactive(&words(&["login", "--status"])));
        assert!(!agy.interactive(&words(&["logout"])));
        assert!(!agy.interactive(&words(&["usage"])));
        assert!(!agy.interactive(&words(&["usage", "--json"])));
        assert!(!agy.interactive(&words(&["conversations", "list"])));
        assert!(!agy.interactive(&words(&["--help"])));
    }

    #[test]
    fn typed_arguments_win_over_configured_ones_for_the_same_option() {
        // Bare invocation keeps all configured arguments.
        assert_eq!(
            merge_args(
                &words(&["--mode", "auto", "--model", "gemini-4-pro"]),
                &words(&[])
            ),
            words(&["--mode", "auto", "--model", "gemini-4-pro"])
        );
        // Same option typed as two words or with `=` replaces the configured one.
        assert_eq!(
            merge_args(
                &words(&["--mode", "auto", "--model", "gemini-4-pro"]),
                &words(&["--mode", "plan"]),
            ),
            words(&["--model", "gemini-4-pro", "--mode", "plan"])
        );
        assert_eq!(
            merge_args(
                &words(&["--mode=auto", "--model", "gemini-4-pro"]),
                &words(&["--mode", "plan"]),
            ),
            words(&["--model", "gemini-4-pro", "--mode", "plan"])
        );
        assert_eq!(
            merge_args(
                &words(&["--mode", "auto"]),
                &words(&["--mode=accept-edits"]),
            ),
            words(&["--mode=accept-edits"])
        );
        // Short/long aliases override each other.
        assert_eq!(
            merge_args(
                &words(&["--approve-for-me", "--model", "o3"]),
                &words(&["-m", "o4-mini"]),
            ),
            words(&["--approve-for-me", "-m", "o4-mini"])
        );
        // Repeatable `-c key=value` replaces only the matching key.
        assert_eq!(
            merge_args(
                &words(&["-c", "approval_policy=never", "-c", "model=o3"]),
                &words(&["-c", "model=o4-mini"]),
            ),
            words(&["-c", "approval_policy=never", "-c", "model=o4-mini"])
        );
        // Arguments after `--` are positional and do not override configured options.
        assert_eq!(
            merge_args(
                &words(&["--mode", "auto"]),
                &words(&["--", "--mode", "plan"]),
            ),
            words(&["--mode", "auto", "--", "--mode", "plan"])
        );
        // Configured policy prevents duplicating the default approval flag.
        let agy = rules("agy");
        let merged = merge_args(&words(&["--mode", "plan"]), &words(&[]));
        assert!(agy.approval(&merged).is_empty());
        let no_policy = merge_args(&words(&["--model", "gemini-4-pro"]), &words(&[]));
        assert_eq!(
            agy.approval(&no_policy),
            &["--dangerously-skip-permissions"]
        );
    }
}
