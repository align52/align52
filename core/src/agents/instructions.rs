//! Per-run instruction channels and read-only user-option detection for every
//! agent adapter (both direct launches and adopted shims).
//!
//! Align52 never rewrites, reorders, merges, deduplicates, or reads a person's
//! own options or the files they name. Before adding its own per-run board
//! option, it scans the tokens before `--` on native encoded bytes for the exact
//! option names it would add; if the person passed one, or on a Windows batch
//! launcher or command-length overflow, Align52 omits its board options and the
//! session hook asks the core for the board sentence once.
use std::ffi::{OsStr, OsString};
use std::path::Path;

use crate::plan_runs::BoardDelivery;

use super::Agent;

/// Environment variable set ONLY for this build's per-run page-turn hooks
/// (`roles.rs` for Claude/Codex, `opencode-board.js` for OpenCode).
/// Legacy 4.0.x project hooks check `ALIGN52_PAGES_EXE` and `ALIGN52_AGY_HOOK`,
/// which this build never sets and explicitly strips so old hooks stay silent.
pub(crate) const RUN_PAGES_EXE_ENV: &str = "ALIGN52_RUN_PAGES_EXE";

/// Legacy 4.0.x project hook trigger variables that must never be passed to
/// any agent (direct, shim, remote, or passthrough).
pub(crate) const LEGACY_HOOK_ENV_VARS: &[&str] = &["ALIGN52_PAGES_EXE", "ALIGN52_AGY_HOOK"];

/// Every Align52 board-delivery and legacy-hook environment variable that shims
/// (both adopted and passthrough) must clear before applying the current run's
/// delivery (including at `Off`).
pub(crate) const BOARD_ENV_VARS: &[&str] = &[
    "ALIGN52_PAGES_EXE",
    "ALIGN52_AGY_HOOK",
    RUN_PAGES_EXE_ENV,
    "ALIGN52_BOARD_TEACH",
    "ALIGN52_KIT_DIR",
    "ALIGN52_START_INSTRUCTIONS",
];

/// Task-instruction channels supported by the launch form of each adapter
/// (matches `8ad86978` for task details and prompts).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Channel {
    Append,
    Hook,
    OpenCode,
    #[cfg(feature = "fixtures")]
    Fixture,
    Message,
}

impl Channel {
    pub fn of(agent: &dyn Agent) -> Self {
        match agent.id() {
            "claude" | "pi" => Self::Append,
            "codex" => Self::Hook,
            "opencode" => Self::OpenCode,
            #[cfg(feature = "fixtures")]
            "fixture" | "fixture-probed" | "fixture-silent" => Self::Fixture,
            _ => Self::Message,
        }
    }

    pub fn configure(
        self,
        instructions: &str,
        argv: &mut Vec<String>,
        env: &mut Vec<(&'static str, String)>,
    ) {
        if instructions.is_empty() {
            return;
        }
        match self {
            Self::Append => {
                argv.splice(1..1, ["--append-system-prompt".into(), instructions.into()]);
            }
            #[cfg(feature = "fixtures")]
            Self::Fixture => {
                let message = argv.len().saturating_sub(1);
                argv.splice(
                    message..message,
                    ["--instructions".into(), instructions.into()],
                );
            }
            Self::OpenCode => env.push(("ALIGN52_START_INSTRUCTIONS", instructions.into())),
            Self::Hook | Self::Message => {}
        }
    }
}

/// Read-only scan result for user-provided options across every token (and
/// saved environment assignments for OpenCode).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct UserBoardOptions {
    /// User already supplied the option Align52 would add for the board sentence:
    /// - `claude`, `pi`: `--append-system-prompt`
    /// - `codex`: `-c` / `--config` setting `developer_instructions`
    /// - `opencode`: `ALIGN52_START_INSTRUCTIONS` in saved command env
    /// - `agy`: `-i` / `--prompt-interactive`
    pub sentence_option: bool,
    /// User already supplied `--plugin-dir` (`claude`).
    pub plugin_dir: bool,
}

impl UserBoardOptions {
    pub(crate) fn merge(self, other: Self) -> Self {
        Self {
            sentence_option: self.sentence_option || other.sentence_option,
            plugin_dir: self.plugin_dir || other.plugin_dir,
        }
    }
}

/// Scans every token of a saved command and typed arguments without regard to
/// position, wrapper, or `--`, comparing exact option names (bare or with an
/// attached value) on native encoded bytes.
///
/// A false hit merely moves the static board sentence to the session hook (no
/// cost); a miss would duplicate an option, so this errs toward hits. Never
/// mutates or reorders any token.
pub(crate) fn scan_tokens<S: AsRef<OsStr>>(agent: &str, tokens: &[S]) -> UserBoardOptions {
    let mut found = UserBoardOptions::default();
    for (i, token) in tokens.iter().enumerate() {
        let bytes = token.as_ref().as_encoded_bytes();
        match agent {
            "claude" => {
                if bytes == b"--append-system-prompt"
                    || bytes.starts_with(b"--append-system-prompt=")
                {
                    found.sentence_option = true;
                } else if bytes == b"--plugin-dir" || bytes.starts_with(b"--plugin-dir=") {
                    found.plugin_dir = true;
                }
            }
            "pi" => {
                if bytes == b"--append-system-prompt"
                    || bytes.starts_with(b"--append-system-prompt=")
                {
                    found.sentence_option = true;
                }
            }
            "codex" => {
                let kv = if bytes == b"-c" || bytes == b"--config" {
                    tokens.get(i + 1).map(|t| t.as_ref().as_encoded_bytes())
                } else {
                    bytes
                        .strip_prefix(b"--config=")
                        .or_else(|| bytes.strip_prefix(b"-c="))
                        .or_else(|| bytes.strip_prefix(b"-c").filter(|r| !r.is_empty()))
                };
                if let Some(kv) = kv
                    && let Some(eq) = kv.iter().position(|&b| b == b'=')
                    && kv[..eq].trim_ascii() == b"developer_instructions"
                {
                    found.sentence_option = true;
                }
            }
            "agy"
                if bytes == b"-i"
                    || bytes == b"--prompt-interactive"
                    || bytes.starts_with(b"--prompt-interactive=")
                    || bytes.starts_with(b"-i=")
                    || (bytes.starts_with(b"-i") && bytes.len() > 2) =>
            {
                found.sentence_option = true;
            }
            _ => {}
        }
    }
    found
}

/// Scans saved command env assignments (`KEY=VAL`) for OpenCode's start-instructions
/// variable.
pub(crate) fn scan_env_assignments(agent: &str, assignments: &[String]) -> UserBoardOptions {
    let mut found = UserBoardOptions::default();
    if agent == "opencode"
        && assignments
            .iter()
            .filter_map(|s| s.split_once('='))
            .any(|(k, _)| k == "ALIGN52_START_INSTRUCTIONS")
    {
        found.sentence_option = true;
    }
    found
}

/// Scans key/value env pairs (as returned by `agents::session_environment`) for
/// OpenCode's start-instructions variable.
pub(crate) fn scan_env_pairs(agent: &str, pairs: &[(String, String)]) -> UserBoardOptions {
    let mut found = UserBoardOptions::default();
    if agent == "opencode" && pairs.iter().any(|(k, _)| k == "ALIGN52_START_INSTRUCTIONS") {
        found.sentence_option = true;
    }
    found
}

/// True when `program` is a Windows batch launcher (`.cmd` or `.bat`).
pub(crate) fn is_windows_batch(program: &Path) -> bool {
    program
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("cmd") || ext.eq_ignore_ascii_case("bat"))
}

/// Accurate conservative length of a single argument when encoded into a
/// Windows `CreateProcessW` command line (accounting for surrounding quotes and
/// backslash doubling before quotes/end) or Unix `execve` argv.
pub(crate) fn encoded_arg_len(arg: &OsStr, is_windows: bool) -> usize {
    if !is_windows {
        return arg.as_encoded_bytes().len().saturating_add(1);
    }
    let s = arg.to_string_lossy();
    let mut len = 3usize; // surrounding quotes + separating space
    let mut backslashes = 0usize;
    for ch in s.chars() {
        let u16s = ch.len_utf16();
        if ch == '\\' {
            backslashes += 1;
            len = len.saturating_add(1);
        } else if ch == '"' {
            len = len.saturating_add(backslashes).saturating_add(2);
            backslashes = 0;
        } else {
            backslashes = 0;
            len = len.saturating_add(u16s);
        }
    }
    len.saturating_add(backslashes)
}

/// Conservative encoded command-line length across platforms for a complete
/// invocation (including executable, wrapper lead, settings, probe args,
/// approvals, plugin dir, board args, and user args).
pub(crate) fn encoded_argv_len<S: AsRef<OsStr>>(argv: &[S], is_windows: bool) -> usize {
    argv.iter().fold(0usize, |acc, arg| {
        acc.saturating_add(encoded_arg_len(arg.as_ref(), is_windows))
    })
}

/// Decides whether board CLI arguments (including Claude's `--plugin-dir`) must
/// be omitted in favour of the core-asked session hook:
/// - `program` is a Windows `.cmd`/`.bat` launcher, or
/// - the complete final command with every generated argument would exceed the
///   platform limit (Windows `CreateProcessW` 32,767 UTF-16 code units with
///   margin, or 32,767 bytes on Unix).
pub(crate) fn board_exceeds_command_limit<S: AsRef<OsStr>>(
    program: &Path,
    is_windows: bool,
    complete_argv_with_board: &[S],
) -> bool {
    if is_windows && is_windows_batch(program) {
        return true;
    }
    let limit = if is_windows { 30_000 } else { 32_767 };
    encoded_argv_len(complete_argv_with_board, is_windows) > limit
}

/// Decides whether a single CLI argument exceeds the platform limit
/// (Linux `MAX_ARG_STRLEN` = 131,072 bytes including NUL on Unix; 30,000 UTF-16
/// code units with margin for Windows `CreateProcessW`). Used for Decision H
/// so oversized Antigravity prompts drop only the board text.
pub(crate) fn single_arg_exceeds_limit(arg: &str, is_windows: bool) -> bool {
    if is_windows {
        encoded_arg_len(OsStr::new(arg), true) > 30_000
    } else {
        arg.len() >= 131_072
    }
}

/// Decides before `SessionAdopt` whether the person's typed arguments or
/// Windows launcher constraints prevent the shim from passing the static board
/// sentence on the CLI or environment (Decision B: carried in one flag on
/// `Adopt`, eliminating any second RPC before spawning).
pub(crate) fn shim_typed_needs_hook(
    agent: &str,
    real_bin: Option<&Path>,
    is_windows: bool,
    user_args: &[OsString],
) -> bool {
    if agent == "agy" {
        return false;
    }
    if scan_tokens(agent, user_args).sentence_option {
        return true;
    }
    if is_windows {
        if real_bin.is_some_and(is_windows_batch) {
            return true;
        }
        if encoded_argv_len(user_args, true) > 24_000 {
            return true;
        }
    } else if encoded_argv_len(user_args, false) > 28_000 {
        return true;
    }
    false
}

/// Final per-run board channel decision made by the shim after probe and
/// command-budget checks, reported to the core on `session.full_permissions`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct ShimDecision {
    /// True when the shim omitted the board sentence from CLI/env and relies
    /// on the core's session hook to deliver it once.
    pub via_hook: bool,
    /// For Claude Code: true when the shim actually passed `--plugin-dir`.
    pub plugin_loaded: bool,
}

/// Applies per-run static board delivery to an adopted shim launch without ever
/// modifying, reordering, or reading any user option. Returns the final
/// [`ShimDecision`] so the shim can communicate it on `session.full_permissions`.
///
/// `base_argv` MUST contain the complete non-board final invocation (program,
/// wrapper lead, `--standalone`, attached hooks/settings, probe arguments,
/// approval flags, kept configured arguments, and user typed arguments) so the
/// platform length check covers every generated argument.
#[allow(clippy::too_many_arguments)]
pub(crate) fn apply_shim_delivery(
    agent: &str,
    program: &Path,
    is_windows: bool,
    delivery: &BoardDelivery,
    base_argv: &[OsString],
    kept_config: &[String],
    user_args: &[OsString],
    saved_env: &[(String, String)],
    force_hook_fallback: bool,
    extra_args: &mut Vec<OsString>,
    extra_env: &mut Vec<(&'static str, String)>,
) -> ShimDecision {
    if delivery.teach {
        extra_env.push(("ALIGN52_BOARD_TEACH", "1".into()));
    }
    if let Some(kit_dir) = &delivery.kit_dir {
        extra_env.push(("ALIGN52_KIT_DIR", kit_dir.to_string_lossy().into_owned()));
    }
    if delivery.is_empty() || agent == "agy" {
        // Antigravity has no per-run session hook, and Align52 never injects a
        // synthetic prompt on bare starts or scans the saved command here (Decision G).
        return ShimDecision::default();
    }
    let user_opts = scan_tokens(agent, kept_config)
        .merge(scan_tokens(agent, user_args))
        .merge(scan_env_pairs(agent, saved_env));

    let fits = |candidate: &[OsString]| -> bool {
        let mut complete = Vec::with_capacity(base_argv.len() + candidate.len());
        complete.extend_from_slice(base_argv);
        complete.extend_from_slice(candidate);
        !board_exceeds_command_limit(program, is_windows, &complete)
    };

    match agent {
        "claude" => {
            let want_plugin = !user_opts.plugin_dir && delivery.plugin_dir.is_some();
            if force_hook_fallback || user_opts.sentence_option {
                // Person passed `--append-system-prompt` (or adoption flagged hook
                // fallback): add no sentence arg; keep `--plugin-dir` only if not
                // batch and within command limit.
                let mut plugin_loaded = false;
                if want_plugin && let Some(dir) = delivery.plugin_dir.as_deref() {
                    let candidate =
                        vec![OsString::from("--plugin-dir"), dir.as_os_str().to_owned()];
                    if fits(&candidate) {
                        extra_args.extend(candidate);
                        plugin_loaded = true;
                    }
                }
                return ShimDecision {
                    via_hook: true,
                    plugin_loaded,
                };
            }
            let mut candidate = Vec::new();
            if want_plugin && let Some(dir) = delivery.plugin_dir.as_deref() {
                candidate.push(OsString::from("--plugin-dir"));
                candidate.push(dir.as_os_str().to_owned());
            }
            let sentence = if want_plugin {
                delivery.sentence.clone()
            } else {
                delivery.sentence_without_plugin()
            };
            if !sentence.is_empty() {
                candidate.push(OsString::from("--append-system-prompt"));
                candidate.push(OsString::from(&sentence));
            }
            if !candidate.is_empty() && fits(&candidate) {
                extra_args.extend(candidate);
                ShimDecision {
                    via_hook: false,
                    plugin_loaded: want_plugin,
                }
            } else {
                // Batch launcher or command-length overflow: add NO board option
                // at all (plugin folder included).
                ShimDecision {
                    via_hook: true,
                    plugin_loaded: false,
                }
            }
        }
        "codex" => {
            if delivery.sentence.is_empty() || force_hook_fallback || user_opts.sentence_option {
                return ShimDecision {
                    via_hook: !delivery.sentence.is_empty(),
                    plugin_loaded: false,
                };
            }
            let setting = format!(
                "developer_instructions={}",
                super::codex::toml(&delivery.sentence)
            );
            let candidate = vec![OsString::from("-c"), OsString::from(&setting)];
            if fits(&candidate) {
                extra_args.extend(candidate);
                ShimDecision::default()
            } else {
                ShimDecision {
                    via_hook: true,
                    plugin_loaded: false,
                }
            }
        }
        "pi" => {
            if delivery.sentence.is_empty() || force_hook_fallback || user_opts.sentence_option {
                return ShimDecision {
                    via_hook: !delivery.sentence.is_empty(),
                    plugin_loaded: false,
                };
            }
            let candidate = vec![
                OsString::from("--append-system-prompt"),
                OsString::from(&delivery.sentence),
            ];
            if fits(&candidate) {
                extra_args.extend(candidate);
                ShimDecision::default()
            } else {
                ShimDecision {
                    via_hook: true,
                    plugin_loaded: false,
                }
            }
        }
        "opencode" => {
            if delivery.sentence.is_empty() || force_hook_fallback || user_opts.sentence_option {
                ShimDecision {
                    via_hook: !delivery.sentence.is_empty(),
                    plugin_loaded: false,
                }
            } else {
                extra_env.push(("ALIGN52_START_INSTRUCTIONS", delivery.sentence.clone()));
                ShimDecision::default()
            }
        }
        _ => ShimDecision::default(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::plan_runs::delivery_for;
    use align52_proto::BoardLevel;

    fn sample_delivery(agent: &str) -> BoardDelivery {
        delivery_for(agent, BoardLevel::Mention, Path::new("/tmp/align52-data"))
    }

    #[test]
    fn windows_batch_launcher_omits_all_board_options_including_plugin_dir() {
        let cmd_exe = Path::new(r"C:\Users\dev\AppData\Roaming\npm\claude.cmd");
        let bat_exe = Path::new(r"C:\tools\codex.BAT");
        let exe_bin = Path::new(r"C:\tools\claude.exe");
        let unix_bin = Path::new("/usr/local/bin/claude");

        let base = vec![
            OsString::from(cmd_exe.as_os_str()),
            OsString::from("--settings"),
            OsString::from("{}"),
        ];
        assert!(board_exceeds_command_limit(cmd_exe, true, &base));
        assert!(board_exceeds_command_limit(bat_exe, true, &base));
        assert!(!board_exceeds_command_limit(exe_bin, true, &base));
        assert!(!board_exceeds_command_limit(unix_bin, false, &base));
        assert!(shim_typed_needs_hook("claude", Some(cmd_exe), true, &[]));
        assert!(!shim_typed_needs_hook("claude", Some(exe_bin), true, &[]));

        // End-to-end shim decision for a Windows `.cmd` launcher adds NO board
        // option at all (neither `--append-system-prompt` nor `--plugin-dir`).
        let d = sample_delivery("claude");
        let mut extra_args = Vec::new();
        let mut extra_env = Vec::new();
        let decision = apply_shim_delivery(
            "claude",
            cmd_exe,
            true,
            &d,
            &base,
            &[],
            &[],
            &[],
            true,
            &mut extra_args,
            &mut extra_env,
        );
        assert!(
            extra_args.is_empty(),
            "Windows .cmd launcher must receive NO board options (plugin-dir included): {extra_args:?}"
        );
        assert!(decision.via_hook);
        assert!(!decision.plugin_loaded);
    }

    #[test]
    fn complete_command_length_check_includes_generated_settings_and_omits_plugin_dir() {
        let unix_bin = Path::new("/usr/local/bin/claude");
        let d = sample_delivery("claude");
        // Base argv already close to the Unix 32,767 limit once generated settings
        // and probe/approval args are included.
        let big_settings = "x".repeat(32_600);
        let base = vec![
            OsString::from("/usr/local/bin/claude"),
            OsString::from("--settings"),
            OsString::from(big_settings),
        ];
        let mut extra_args = Vec::new();
        let mut extra_env = Vec::new();
        let decision = apply_shim_delivery(
            "claude",
            unix_bin,
            false,
            &d,
            &base,
            &[],
            &[],
            &[],
            false,
            &mut extra_args,
            &mut extra_env,
        );
        assert!(
            extra_args.is_empty(),
            "length overflow must omit ALL board options including --plugin-dir: {extra_args:?}"
        );
        assert!(decision.via_hook);
        assert!(!decision.plugin_loaded);
    }

    #[test]
    fn single_arg_limit_catches_linux_max_arg_strlen_and_windows_limit() {
        let fits_unix = "a".repeat(131_071);
        let over_unix = "a".repeat(131_072);
        assert!(!single_arg_exceeds_limit(&fits_unix, false));
        assert!(single_arg_exceeds_limit(&over_unix, false));
        let fits_win = "a".repeat(29_990);
        let over_win = "a".repeat(30_005);
        assert!(!single_arg_exceeds_limit(&fits_win, true));
        assert!(single_arg_exceeds_limit(&over_win, true));
    }

    #[test]
    fn scanner_checks_every_token_on_native_bytes_without_position_assumptions() {
        // Decision 6: scan every token without regard to position, wrapper, or `--`;
        // a false hit safely routes the sentence to the hook, whereas a miss duplicates an option.
        assert_eq!(
            scan_tokens("claude", &["--", "--append-system-prompt", "mine"]),
            UserBoardOptions {
                sentence_option: true,
                plugin_dir: false,
            }
        );
        assert_eq!(
            scan_tokens("claude", &["--", "--plugin-dir", "/tmp/p"]),
            UserBoardOptions {
                sentence_option: false,
                plugin_dir: true,
            }
        );
        // Saved command with program name in option value still hits.
        assert!(
            scan_tokens("claude", &["claude", "--append-system-prompt", "claude"]).sentence_option
        );
        // Pi `-c` before `--append-system-prompt` (Plausible 2) still hits.
        assert!(scan_tokens("pi", &["-c", "--append-system-prompt", "mine"]).sentence_option);
        assert_eq!(
            scan_tokens(
                "claude",
                &["--append-system-prompt=mine", "--plugin-dir", "/tmp/p"]
            ),
            UserBoardOptions {
                sentence_option: true,
                plugin_dir: true,
            }
        );
        assert_eq!(
            scan_tokens("codex", &["-c", "developer_instructions=\"mine\""]),
            UserBoardOptions {
                sentence_option: true,
                plugin_dir: false,
            }
        );
        assert_eq!(
            scan_tokens("codex", &["--config=developer_instructions=\"mine\""]),
            UserBoardOptions {
                sentence_option: true,
                plugin_dir: false,
            }
        );
        assert_eq!(
            scan_tokens("agy", &["--prompt-interactive=hello"]),
            UserBoardOptions {
                sentence_option: true,
                plugin_dir: false,
            }
        );
        // Native non-UTF-8 attached option values on Unix MUST still be detected (Finding 20).
        #[cfg(unix)]
        {
            use std::os::unix::ffi::OsStringExt;
            let attached_plugin = OsString::from_vec(b"--plugin-dir=/tmp/\xff/plug".to_vec());
            let attached_prompt = OsString::from_vec(b"--append-system-prompt=keep-\xfe".to_vec());
            let found = scan_tokens("claude", &[attached_plugin, attached_prompt]);
            assert!(
                found.plugin_dir,
                "attached non-UTF-8 --plugin-dir must be detected"
            );
            assert!(
                found.sentence_option,
                "attached non-UTF-8 --append-system-prompt must be detected"
            );

            let codex_non_utf8 =
                OsString::from_vec(b"--config=developer_instructions=\xff".to_vec());
            assert!(
                scan_tokens("codex", &[codex_non_utf8]).sentence_option,
                "attached non-UTF-8 codex developer_instructions must be detected"
            );
        }
    }
}
