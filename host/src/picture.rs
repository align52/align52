//! “The picture panel”: serve a requested recording a range at a time. A Quick Look
//! image is made on demand in a private temporary folder and removed after the reply.
use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::Path;

fn mime(path: &Path) -> Option<&'static str> {
    Some(match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "mp4" | "m4v" => "video/mp4",
        "webm" => "video/webm",
        "mov" => "video/quicktime",
        "wav" => "audio/wav",
        "mp3" => "audio/mpeg",
        "m4a" => "audio/mp4",
        "ogg" => "audio/ogg",
        "flac" => "audio/flac",
        _ => return None,
    })
}

fn range(header: &str, size: u64) -> Option<(u64, u64)> {
    let (start, end) = header.strip_prefix("bytes=")?.split_once('-')?;
    if size == 0 {
        return None;
    }
    if start.is_empty() {
        let suffix = end.parse::<u64>().ok()?;
        return (suffix > 0).then_some((size.saturating_sub(suffix), size - 1));
    }
    let start = start.parse().ok()?;
    let end = if end.is_empty() { size - 1 } else { end.parse::<u64>().ok()?.min(size - 1) };
    (start <= end).then_some((start, end))
}

pub fn media(out: &mut impl Write, head: &str, path: &Path) -> io::Result<()> {
    let Some(kind) = mime(path) else {
        return out.write_all(b"HTTP/1.1 415 Unsupported Media Type\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
    };
    let mut file = File::open(path)?;
    let size = file.metadata()?.len();
    let header = head.lines().filter_map(|line| line.split_once(':')).find(|(k, _)| k.eq_ignore_ascii_case("range"));
    let length = if let Some((_, value)) = header {
        let Some((first, last)) = range(value.trim(), size) else {
            return write!(
                out,
                "HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */{size}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            );
        };
        file.seek(SeekFrom::Start(first))?;
        write!(out, "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes {first}-{last}/{size}\r\n")?;
        last - first + 1
    } else {
        out.write_all(b"HTTP/1.1 200 OK\r\n")?;
        size
    };
    write!(out, "Content-Type: {kind}\r\nContent-Length: {length}\r\nAccept-Ranges: bytes\r\nAccess-Control-Allow-Origin: *\r\nX-Content-Type-Options: nosniff\r\nContent-Security-Policy: sandbox; default-src 'none'\r\nConnection: close\r\n\r\n")?;
    io::copy(&mut file.take(length), out)?;
    Ok(())
}

#[cfg(target_os = "macos")]
pub fn thumbnail(out: &mut impl Write, path: &Path) -> io::Result<()> {
    use std::os::unix::fs::DirBuilderExt;
    use std::process::{Command, Stdio};
    let dir = std::env::temp_dir().join(format!("align52-ql-{}", align52_proto::BoardId::mint().uuid()));
    std::fs::DirBuilder::new().mode(0o700).create(&dir)?;
    let result = (|| {
        let status = Command::new("/usr/bin/qlmanage")
            .args(["-t", "-s", "1000", "-o"])
            .arg(&dir)
            .arg(path)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()?;
        let mut name = path.file_name().unwrap_or_default().to_owned();
        name.push(".png");
        if status.success() {
            if let Ok(bytes) = std::fs::read(dir.join(name)) {
                if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
                    write!(
                        out,
                        "HTTP/1.1 200 OK\r\nContent-Type: image/png\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        bytes.len()
                    )?;
                    return out.write_all(&bytes);
                }
            }
        }
        out.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
    })();
    let _ = std::fs::remove_dir_all(dir);
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn media_ranges_cover_seeking_and_open_ends() {
        assert_eq!(range("bytes=2-4", 10), Some((2, 4)));
        assert_eq!(range("bytes=-20", 10), Some((0, 9)));
        assert_eq!(range("bytes=5-", 10), Some((5, 9)));
        for s in ["bytes=10-", "bytes=5-4", "bytes=-0", "bytes=1,2", "bytes=0-1,3-4"] {
            assert_eq!(range(s, 10), None);
        }
    }
}
