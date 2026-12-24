//! Both transports use the very same bootstrap bytes and bounded probe reader.
use std::io::{self, BufRead};

pub const BOOTSTRAP: &str = include_str!("rollout.sh");

pub fn command(build: &str, x86_sha: &str, arm_sha: &str) -> Vec<String> {
    [
        "sh",
        "-c",
        BOOTSTRAP,
        "align52-rollout",
        build,
        x86_sha,
        arm_sha,
    ]
    .map(str::to_owned)
    .into()
}

#[derive(Debug, PartialEq, Eq)]
pub enum Probe {
    Ready,
    NeedX86,
    NeedArm,
}

/// Keep this same reader for the mux. Bytes prefetched after READY belong to it.
pub fn probe(from: &mut impl BufRead) -> io::Result<Probe> {
    use std::io::Read;
    let mut budget = 64 * 1024;
    let mut line = Vec::new();
    while budget > 0 {
        line.clear();
        let n = from.take(budget).read_until(b'\n', &mut line)?;
        if n == 0 {
            return Err(io::ErrorKind::UnexpectedEof.into());
        }
        budget -= n as u64;
        let Some(line) = line.strip_suffix(b"\n") else {
            break;
        };
        match line.strip_suffix(b"\r").unwrap_or(line) {
            b"A52 READY" => return Ok(Probe::Ready),
            b"A52 NEED linux x86_64 gz=1" => return Ok(Probe::NeedX86),
            b"A52 NEED linux aarch64 gz=1" => return Ok(Probe::NeedArm),
            _ => {}
        }
    }
    Err(io::Error::new(
        io::ErrorKind::InvalidData,
        "missing rollout marker",
    ))
}
