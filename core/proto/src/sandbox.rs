//! Sandbox ("Safe YOLO") shared configuration, validation and model-provider host allowlist.

/// Maximum length of a container image reference.
pub const MAX_SANDBOX_IMAGE: usize = 256;

/// Maximum number of remembered sandbox images per project.
pub const MAX_SANDBOX_IMAGES: usize = 8;

/// Ready container image preselected when a project has no remembered image.
pub const DEFAULT_SANDBOX_IMAGE: &str = "debian:bookworm";

/// The four ready sandbox images offered in New session, with their labels.
pub const READY_SANDBOX_IMAGES: [(&str, &str); 4] = [
    ("debian:bookworm", "Shell"),
    ("node:22-bookworm", "JavaScript"),
    ("python:3.12-bookworm", "Python scripts"),
    ("rust:bookworm", "Cargo"),
];

/// Returns whether `image` is one of [`READY_SANDBOX_IMAGES`].
pub fn is_ready_sandbox_image(image: &str) -> bool {
    READY_SANDBOX_IMAGES
        .iter()
        .any(|(ready, _)| *ready == image)
}

/// The most recently used image, falling back to the ready shell.
pub fn preferred_sandbox_image(remembered: &[String]) -> &str {
    if let Some(last) = remembered
        .first()
        .map(String::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return last;
    }
    DEFAULT_SANDBOX_IMAGE
}

/// Move the last used image to the front, evicting the oldest when full.
pub fn remember_sandbox_image(remembered: &mut Vec<String>, image: String) {
    remembered.retain(|existing| existing != &image);
    remembered.insert(0, image);
    remembered.truncate(MAX_SANDBOX_IMAGES);
}

/// Validates, trims, deduplicates and caps a list of remembered sandbox images.
pub fn normalize_sandbox_images(raw: Vec<String>) -> Result<Vec<String>, &'static str> {
    let mut out = Vec::with_capacity(raw.len().min(MAX_SANDBOX_IMAGES));
    for item in raw {
        let trimmed = item.trim();
        validate_sandbox_image(trimmed)?;
        if !out.iter().any(|existing: &String| existing == trimmed) {
            out.push(trimmed.to_owned());
        }
    }
    out.truncate(MAX_SANDBOX_IMAGES);
    Ok(out)
}

words! {
    /// Outbound network policy for a project's sandbox containers.
    #[derive(Default)]
    pub enum SandboxNetwork {
        /// `--network=none`: no outbound network interface inside the sandbox.
        None,
        /// Private `--internal` container network with an allowlisted egress proxy
        /// reaching only model providers' HTTPS endpoints.
        #[default]
        Providers,
        /// Standard container bridge networking with full outbound access.
        Full,
    }
}

impl SandboxNetwork {
    pub fn as_str(self) -> &'static str {
        match self {
            SandboxNetwork::None => "none",
            SandboxNetwork::Providers => "providers",
            SandboxNetwork::Full => "full",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            SandboxNetwork::None => "No network",
            SandboxNetwork::Providers => "Model providers",
            SandboxNetwork::Full => "Full network",
        }
    }
}

/// `session.sandbox`: an agent a person runs outside a sandbox asks Align52
/// to open one for its session's project, with its own agent
/// (`align52 sandbox`). The core only passes the request on: the workspace
/// window that shows the session asks the person, and starts the sandbox
/// as it does for them once they agree. A running sandbox is never changed.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct AskSandbox {
    /// What this one sandbox may reach. Without it the project's setting
    /// is used; the setting itself stays as it is either way.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub network: Option<SandboxNetwork>,
}

/// What `session.sandbox` passed on: the project by its name, and what the
/// sandbox will reach.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct SandboxAsked {
    pub project: String,
    pub network: SandboxNetwork,
}

/// A session's request for a sandbox, on its row in the one change that
/// says it (`Session::sandbox_ask`): in memory only, and gone from the row's
/// next change. Each has its own `id`, so a window answers it once.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct SandboxAsk {
    #[cfg_attr(test, ts(type = "string"))]
    pub id: crate::Uuid,
    pub network: SandboxNetwork,
}

/// `session.sandbox_diff`: an agent on this computer reads its project's ended
/// sandboxes waiting for review, or one ended sandbox's changed files and
/// unified diff (`align52 sandbox diff [<name>]`). Reading never keeps or
/// discards.
#[derive(Clone, Debug, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct ReadSandboxDiff {
    /// The sandbox's display name (for example `sandbox-a31c52`). When omitted,
    /// lists this project's ended sandboxes waiting for review.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "crate::within::<{ crate::MAX_LINE }, _, _>"
    )]
    #[cfg_attr(test, ts(optional))]
    pub name: Option<String>,
    /// Bytes the caller grants the core on the diff stream at once.
    #[serde(default)]
    pub credit: u32,
}

/// One ended sandbox waiting for review in a project.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct SandboxReviewItem {
    pub name: String,
    pub image: String,
    pub network: SandboxNetwork,
    pub files: u32,
    pub insertions: u32,
    pub deletions: u32,
}

/// One review notice flagged on a changed file (for example executable mode or Git settings).
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct SandboxReviewNotice {
    pub path: String,
    pub label: String,
}

/// The reply of `session.sandbox_diff`: either the list of ended sandboxes
/// waiting for review in this project, or one ended sandbox's review details
/// with the unified diff carried on a stream.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub enum SandboxDiffReply {
    List {
        sandboxes: Vec<SandboxReviewItem>,
    },
    Diff {
        sandbox: SandboxReviewItem,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        oversized: Option<String>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        notices: Vec<SandboxReviewNotice>,
        files: Vec<crate::ChangedFile>,
        /// Files changed that `files` leaves out when the reply is bounded.
        more: u32,
        stream: crate::Opened,
        /// Bytes of the diff. The stream carries at most [`crate::MAX_DIFF`] of them.
        #[cfg_attr(test, ts(type = "number"))]
        size: u64,
        /// The stream ends before the diff does.
        cut: bool,
    },
}

/// Exact lowercase HTTPS hostnames (port 443 only) shared by all agents in a sandbox
/// configured with [`SandboxNetwork::Providers`].
///
/// Wildcards are intentionally avoided so a sandboxed agent cannot reach
/// arbitrary storage buckets, repositories or general web services hosted on
/// shared parent domains.
pub const MODEL_PROVIDER_HOSTS: &[&str] = &[
    // Anthropic / Claude Code
    "api.anthropic.com",
    // Claude Code's sign-in made in a sandbox: it exchanges the browser's code for its token and
    // renews it at `https://platform.claude.com/v1/oauth/token`, and asks for the account at
    // `https://api.anthropic.com/api/oauth/profile` (its program in the shared install,
    // `.local/share/claude/versions/2.1.347`, Claude Code 2.1.347). Its pages
    // (`https://claude.com/cai/oauth/authorize`, `https://platform.claude.com/oauth/code/success`)
    // open in the person's browser, not from the sandbox; nothing of `claude.ai` or `claude.com`
    // is needed from it.
    "platform.claude.com",
    // OpenAI / Codex
    "api.openai.com",
    // Codex's sign-in made in a sandbox: its issuer, token renewal
    // (`https://auth.openai.com/oauth/token`) and device sign-in (`/api/accounts/deviceauth/...`)
    // are all on this host (its program, `vendor/x86_64-unknown-linux-musl/bin/codex` of
    // `@openai/codex` 0.177.4-linux-x64). Its `auth.api.openai.org` is for an agent's own
    // identity, not a person's sign-in, and is not added.
    "auth.openai.com",
    "chatgpt.com",
    // Google / Gemini / Antigravity
    "generativelanguage.googleapis.com",
    "cloudcode-pa.googleapis.com",
    "daily-cloudcode-pa.sandbox.googleapis.com",
    // Antigravity's personal and Workspace plans use both production hosts.
    // https://antigravity.google/docs/business/networking/
    "daily-cloudcode-pa.googleapis.com",
    "aicode.googleapis.com",
    "oauth2.googleapis.com",
    // OpenRouter, DeepSeek, Mistral, Groq, xAI, Together, Fireworks, Cerebras
    "openrouter.ai",
    "api.deepseek.com",
    "api.mistral.ai",
    "api.groq.com",
    "api.x.ai",
    "api.together.xyz",
    "api.fireworks.ai",
    "api.cerebras.ai",
    // Baseten, NVIDIA, Moonshot, MiniMax, GitHub Copilot, OpenCode
    "inference.baseten.co",
    "integrate.api.nvidia.com",
    "api.moonshot.ai",
    "api.moonshot.cn",
    "api.minimax.io",
    "api.minimax.chat",
    "api.githubcopilot.com",
    "opencode.ai",
];

/// Returns whether `host` matches one of [`MODEL_PROVIDER_HOSTS`].
pub fn is_allowed_provider_host(host: &str) -> bool {
    let trimmed = host.strip_suffix('.').unwrap_or(host);
    if trimmed.is_empty() || trimmed.len() > 253 || !trimmed.is_ascii() {
        return false;
    }
    let lower = trimmed.to_ascii_lowercase();
    MODEL_PROVIDER_HOSTS.contains(&lower.as_str())
}

/// Validates a non-empty OCI container image reference without invoking a shell.
pub fn validate_sandbox_image(image: &str) -> Result<(), &'static str> {
    if image.is_empty() {
        return Err("Enter a container image name such as debian:bookworm.");
    }
    if image.len() > MAX_SANDBOX_IMAGE {
        return Err("The container image name is too long.");
    }
    if image.starts_with('-') || image.starts_with('/') || image.starts_with(':') {
        return Err("A container image name cannot start with a dash, slash or colon.");
    }
    if image.contains("..") || image.contains("//") {
        return Err("Enter a valid container image name.");
    }
    if !image
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b"._:/@-".contains(&b))
    {
        return Err(
            "Use only a container image name such as debian:bookworm without spaces or shell characters.",
        );
    }
    if image.ends_with('/') || image.ends_with(':') || image.ends_with('@') {
        return Err("Enter a complete container image name.");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn image_validation_admits_oci_references_and_refuses_flags_or_shell_syntax() {
        for ok in [
            "alpine:latest",
            "debian:bookworm",
            "node:22-slim",
            "ghcr.io/acme/dev-sandbox:v1.2.3",
            "localhost:5000/my_app/image@sha256:0123456789abcdef",
        ] {
            validate_sandbox_image(ok).unwrap();
        }
        for bad in [
            "-v",
            "--privileged",
            "alpine latest",
            "alpine;rm -rf /",
            "alpine$(id)",
            "alpine`id`",
            "/etc/passwd",
            "repo//img",
            "repo/../img",
            "alpine:",
            "alpine/",
            "alpine\nlatest",
        ] {
            assert!(
                validate_sandbox_image(bad).is_err(),
                "expected {bad:?} to be rejected"
            );
        }
    }

    #[test]
    fn provider_allowlist_matches_exact_hosts_only() {
        assert!(is_allowed_provider_host("api.anthropic.com"));
        assert!(is_allowed_provider_host("API.OPENAI.COM."));
        assert!(is_allowed_provider_host(
            "generativelanguage.googleapis.com"
        ));
        assert!(!is_allowed_provider_host("example.com"));
        assert!(!is_allowed_provider_host("evil.api.anthropic.com"));
        assert!(!is_allowed_provider_host("api.anthropic.com.evil.test"));
        assert!(!is_allowed_provider_host("storage.googleapis.com"));
        assert!(!is_allowed_provider_host("github.com"));
        assert!(!is_allowed_provider_host("127.0.0.1"));
        assert!(!is_allowed_provider_host("169.254.169.254"));
    }

    /// A sign-in made inside a sandbox reaches its maker's token host and no other of its
    /// hosts: the sign-in pages open in the person's browser. Codex's (`auth.openai.com`) was
    /// on the list already.
    #[test]
    fn a_sign_in_in_a_sandbox_reaches_its_token_host_and_nothing_wider() {
        assert!(is_allowed_provider_host("platform.claude.com"));
        assert!(is_allowed_provider_host("auth.openai.com"));
        assert!(is_allowed_provider_host("oauth2.googleapis.com"));
        assert!(is_allowed_provider_host(
            "daily-cloudcode-pa.googleapis.com"
        ));
        assert!(is_allowed_provider_host("aicode.googleapis.com"));
        for not in [
            "accounts.google.com",
            "antigravity.google",
            "aicode.googleapis.com.example",
            "claude.ai",
            "claude.com",
            "console.anthropic.com",
            "evil.platform.claude.com",
            "platform.claude.com.evil.test",
            "auth.api.openai.org",
        ] {
            assert!(!is_allowed_provider_host(not), "{not}");
        }
    }

    #[test]
    fn preferred_image_and_remembering_respect_recency_and_limit() {
        assert_eq!(preferred_sandbox_image(&[]), DEFAULT_SANDBOX_IMAGE);
        assert!(is_ready_sandbox_image("debian:bookworm"));
        assert!(is_ready_sandbox_image("node:22-bookworm"));
        assert!(is_ready_sandbox_image("python:3.12-bookworm"));
        assert!(is_ready_sandbox_image("rust:bookworm"));
        assert!(!is_ready_sandbox_image("ghcr.io/tidepool/web:2"));

        let mut list = Vec::new();
        for i in 1..=8 {
            remember_sandbox_image(&mut list, format!("ghcr.io/acme/img:{i}"));
        }
        assert_eq!(list.len(), MAX_SANDBOX_IMAGES);
        assert_eq!(list[0], "ghcr.io/acme/img:8");
        assert_eq!(list[7], "ghcr.io/acme/img:1");
        assert_eq!(preferred_sandbox_image(&list), "ghcr.io/acme/img:8");

        remember_sandbox_image(&mut list, "ghcr.io/acme/img:9".into());
        assert_eq!(list.len(), MAX_SANDBOX_IMAGES);
        assert_eq!(list[0], "ghcr.io/acme/img:9");
        assert!(!list.contains(&"ghcr.io/acme/img:1".to_owned()));

        // Reusing an already remembered image moves it to index 0 without growing the list.
        remember_sandbox_image(&mut list, "ghcr.io/acme/img:5".into());
        assert_eq!(list.len(), MAX_SANDBOX_IMAGES);
        assert_eq!(list[0], "ghcr.io/acme/img:5");

        // Normalization trims, deduplicates, rejects bad names, and caps the list.
        let normalized = normalize_sandbox_images(vec![
            " ghcr.io/acme/a:1 ".into(),
            "ghcr.io/acme/a:1".into(),
            "node:22-bookworm".into(),
        ])
        .unwrap();
        assert_eq!(normalized, vec!["ghcr.io/acme/a:1", "node:22-bookworm"]);
        assert!(normalize_sandbox_images(vec!["".into()]).is_err());
        assert!(normalize_sandbox_images(vec!["--privileged".into()]).is_err());
    }
}
