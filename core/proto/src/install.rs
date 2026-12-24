//! Where the host installs executables for the service and its terminals.
use std::path::{Path, PathBuf};

/// Design §3 orders the three release numbers. Two fingerprints of the
/// same version, or an unfamiliar build name, cannot authorise retirement.
pub fn is_newer(host: &str, running: &str) -> bool {
    fn version(build: &str) -> Option<[u64; 3]> {
        let (version, identity) = build.split_once('+')?;
        if identity.is_empty() {
            return None;
        }
        let mut fields = version.split('.');
        let triple = [
            fields.next()?.parse().ok()?,
            fields.next()?.parse().ok()?,
            fields.next()?.parse().ok()?,
        ];
        fields.next().is_none().then_some(triple)
    }
    matches!((version(host), version(running)), (Some(host), Some(core)) if host > core)
}

pub fn executable_root(data: &Path) -> PathBuf {
    #[cfg(target_os = "macos")]
    if let Some(home) = std::env::var_os("HOME") {
        return mac_root(data, Path::new(&home));
    }
    data.into()
}

#[cfg(any(test, target_os = "macos"))]
fn mac_root(data: &Path, home: &Path) -> PathBuf {
    let protected = home.join("Library/Application Support");
    let real_protected = protected
        .canonicalize()
        .unwrap_or_else(|_| protected.clone());
    let actual = data.canonicalize().unwrap_or_else(|_| data.to_owned());
    // Protect both traversal through an alias inside Application Support and
    // an apparently safe alias whose executable resolves into the protected tree.
    match actual
        .strip_prefix(real_protected)
        .or_else(|_| data.strip_prefix(&protected))
    {
        Ok(relative) => home.join(".align52/installs").join(relative),
        Err(_) => data.into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn protected_data_folders_have_separate_executable_trees() {
        let home = Path::new("/test-home");
        for name in ["Align52", "Align52 Review", "custom/Align52"] {
            let data = home.join("Library/Application Support").join(name);
            assert_eq!(
                mac_root(&data, home),
                home.join(".align52/installs").join(name)
            );
        }
        let private = Path::new("/tmp/fixture");
        assert_eq!(mac_root(private, home), private);
    }
    #[cfg(unix)]
    #[test]
    fn an_alias_into_application_support_uses_the_same_installation() {
        let home = align52_test_folder::root();
        let data = home.join("Library/Application Support/Align52 Review");
        std::fs::create_dir_all(&data).unwrap();
        let alias = home.join("alternate-data");
        std::os::unix::fs::symlink(&data, &alias).unwrap();
        assert_eq!(
            mac_root(&alias, &home),
            home.join(".align52/installs/Align52 Review")
        );
        let outside = home.join("external");
        std::fs::create_dir(&outside).unwrap();
        let hidden = home.join("Library/Application Support/External Review");
        std::os::unix::fs::symlink(&outside, &hidden).unwrap();
        assert_eq!(
            mac_root(&hidden, &home),
            home.join(".align52/installs/External Review")
        );
    }
}
