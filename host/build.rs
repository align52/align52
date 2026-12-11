fn main() {
    // Design §3. Both packagers stamp the bundled core. The host copies it to
    // <data>/bin/<build>/ and requests idle retirement only for an older release.
    println!("cargo:rerun-if-changed=binaries/build.txt");
    let build = std::fs::read_to_string("binaries/build.txt").unwrap_or_else(|_| "unbuilt".into());
    println!("cargo:rustc-env=ALIGN52_CORE_BUILD={}", build.trim());
    // Whether this build updates itself, and a key in place of tauri.conf.json's: the release workflow's (src/update.rs).
    println!("cargo:rerun-if-env-changed=ALIGN52_UPDATES");
    println!("cargo:rerun-if-env-changed=ALIGN52_UPDATE_KEY");
    if std::env::var("PROFILE").as_deref() == Ok("release") {
        for path in [
            "binaries/remote-linux",
            "scripts/remote-linux.cjs",
            "scripts/core-build.cjs",
            "../core/src",
            "../core/proto/src",
            "../core/Cargo.toml",
            "../core/proto/Cargo.toml",
            "../core/Cargo.lock",
            "tauri.conf.json",
        ] {
            println!("cargo:rerun-if-changed={path}");
        }
        println!("cargo:rerun-if-env-changed=ALIGN52_VERSION");
        let verified = std::process::Command::new("node")
            .args(["scripts/remote-linux.cjs", "--check"])
            .status()
            .expect("Node is required to verify the remote Linux cores");
        assert!(verified.success(), "The release requires both verified remote Linux cores");
    } else {
        // An unbundled debug host can exercise local sessions on its own.
        std::fs::create_dir_all("binaries/remote-linux").expect("create debug resources directory");
    }
    tauri_build::build()
}
