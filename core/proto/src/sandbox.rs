//! Sandbox ("Safe YOLO") shared configuration, validation and model-provider host allowlist.

/// Maximum length of a container image reference.
pub const MAX_SANDBOX_IMAGE: usize = 256;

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

/// Exact lowercase HTTPS hostnames (port 443 only) reachable from a sandbox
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

/// Validates and normalizes a container image reference from Settings.
/// An empty or whitespace-only string returns `Ok(None)` (clears the setting).
pub fn normalize_sandbox_image(raw: &str) -> Result<Option<String>, &'static str> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    validate_sandbox_image(trimmed)?;
    Ok(Some(trimmed.to_owned()))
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
            assert_eq!(normalize_sandbox_image(ok).unwrap().as_deref(), Some(ok));
        }
        assert_eq!(normalize_sandbox_image("   ").unwrap(), None);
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
        for not in [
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
}
