//! A secret held in memory, such as a provider's key for sandboxes
//! (`sandbox::key_route`, `sandbox::key_keep`): shown nowhere, since its
//! `Debug` says only that it is there and it cannot be serialized, and
//! overwritten when it is let go.

use std::fmt;

/// A secret in memory whose bytes are overwritten when it is dropped. Taking
/// a `String` moves its buffer in, so no copy is left behind by the taking.
pub struct Wiped(String);

impl Wiped {
    pub fn new(value: String) -> Wiped {
        Wiped(value)
    }

    /// The secret itself, for the one place it is handed to.
    pub fn reveal(&self) -> &str {
        &self.0
    }
}

impl fmt::Debug for Wiped {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Wiped(..)")
    }
}

impl Drop for Wiped {
    fn drop(&mut self) {
        wipe(std::mem::take(&mut self.0).into_bytes());
    }
}

/// Overwrites `bytes` before they are let go.
pub fn wipe(mut bytes: Vec<u8>) {
    bytes.fill(0);
    std::hint::black_box(&bytes);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_secret_in_memory_is_shown_nowhere() {
        let kept = Wiped::new("a52-made-up-secret".to_owned());
        assert_eq!(format!("{kept:?}"), "Wiped(..)");
        assert_eq!(kept.reveal(), "a52-made-up-secret");
    }
}
