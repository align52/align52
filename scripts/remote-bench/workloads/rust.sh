set -eu
mkdir src
cat >Cargo.toml <<'TOML'
[package]
name = "sandbox-build"
version = "0.1.0"
edition = "2021"
[dependencies]
memchr = "=2.7.4"
itoa = "=1.0.14"
ryu = "=1.0.19"
TOML
cat >src/main.rs <<'RUST'
fn main() {
    assert_eq!(memchr::memchr(b'7', itoa::Buffer::new().format(17).as_bytes()), Some(1));
    assert_eq!(ryu::Buffer::new().format(1.5), "1.5");
}
RUST
cargo build && ./target/debug/sandbox-build
