use std::fs;
use std::path::Path;

fn main() {
    println!("cargo:rerun-if-env-changed=ALIGN52_BUILD");
    println!("cargo:rerun-if-env-changed=ALIGN52_VERSION");
    let tauri_conf = Path::new("../host/tauri.conf.json");
    if tauri_conf.exists() {
        println!("cargo:rerun-if-changed=../host/tauri.conf.json");
    }
    let version = std::env::var("ALIGN52_BUILD")
        .ok()
        .and_then(|b| {
            b.split('+')
                .next()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
        })
        .or_else(|| {
            std::env::var("ALIGN52_VERSION")
                .ok()
                .map(|s| s.trim().to_owned())
                .filter(|s| !s.is_empty())
        })
        .or_else(|| read_tauri_version(tauri_conf))
        .unwrap_or_else(|| env!("CARGO_PKG_VERSION").to_owned());
    println!("cargo:rustc-env=ALIGN52_APP_VERSION={version}");

    #[cfg(windows)]
    embed_windows_resource(&version);
}

#[cfg(windows)]
fn embed_windows_resource(version: &str) {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("windows") {
        return;
    }
    if std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc") {
        // Windows otherwise guesses that update-<hash>.exe is an installer.
        // All integration tests run with the account that invoked Cargo.
        println!("cargo:rustc-link-arg-tests=/MANIFEST:EMBED");
        println!("cargo:rustc-link-arg-tests=/MANIFESTUAC:level='asInvoker'");
    }
    let mut res = tauri_winres::WindowsResource::new();
    let icon = Path::new("../host/icons/icon.ico");
    if icon.exists() {
        println!("cargo:rerun-if-changed=../host/icons/icon.ico");
        res.set_icon("../host/icons/icon.ico");
    }
    let numeric = pack_version(version);
    res.set_version_info(tauri_winres::VersionInfo::FILEVERSION, numeric);
    res.set_version_info(tauri_winres::VersionInfo::PRODUCTVERSION, numeric);
    res.set("CompanyName", "Align52");
    res.set("ProductName", "Align52");
    res.set("FileDescription", "Align52 service and command");
    res.set("FileVersion", version);
    res.set("ProductVersion", version);
    res.set("InternalName", "align52");
    res.set("OriginalFilename", "align52.exe");
    res.compile_for(&["align52"])
        .expect("embed Windows icon and version resource for align52.exe");
}

#[cfg(windows)]
fn pack_version(version: &str) -> u64 {
    let mut parts = version.split('.').map(|s| s.parse::<u16>().unwrap_or(0));
    let major = u64::from(parts.next().unwrap_or(0));
    let minor = u64::from(parts.next().unwrap_or(0));
    let patch = u64::from(parts.next().unwrap_or(0));
    let build = u64::from(parts.next().unwrap_or(0));
    (major << 48) | (minor << 32) | (patch << 16) | build
}

fn read_tauri_version(path: &Path) -> Option<String> {
    let text = fs::read_to_string(path).ok()?;
    for line in text.lines() {
        let trimmed = line.trim();
        let Some(rest) = trimmed.strip_prefix("\"version\"") else {
            continue;
        };
        let rest = rest.trim_start().strip_prefix(':')?.trim_start();
        let rest = rest.strip_prefix('"')?;
        let end = rest.find('"')?;
        let value = rest[..end].trim();
        if !value.is_empty() {
            return Some(value.to_owned());
        }
    }
    None
}
