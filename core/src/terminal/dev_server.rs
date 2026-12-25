//! Listener announcements belong to a live terminal. Only announced endpoints and
//! the person's fixed endpoint get a TCP liveness check.
use super::*;
use align52_proto::{DevServer, ProjectSettings};
use regex::Regex;
use std::cell::Cell;
use std::collections::BTreeMap;
use std::sync::LazyLock;

#[derive(Default)]
pub(super) struct Detector {
    line: Vec<u8>,
    overflow: bool,
    probes: BTreeMap<String, Probe>,
}

static ANSI: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\))").unwrap()
});
static LABEL: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(concat!(
    r"(?ix)^\s*(?:[➜➞✔✓┃-]\s*)?(?:",
    r"(?:<i>\s*\[webpack-dev-server\]\s*)?(?:local|loopback)(?:\s*:\s*|\s+)|",
    r"\[remix-serve\]\s+|ready\s+-\s+started\s+server\s+on\s+\S+,\s+url:\s+|",
    r"(?:remix\s+app\s+server\s+started\s+at|starting\s+development\s+server\s+at|(?:\*\s*)?listening\s+(?:on|at)|(?:project\s+is\s+|server\s+)running\s+at)\s+|",
    r"serving\s+http\s+on\s+\S+\s+port\s+\d+\s+\()"
)).unwrap()
});

fn announcements(bytes: &[u8]) -> Vec<String> {
    let line = String::from_utf8_lossy(bytes);
    // npm may erase its progress spinner and write the banner on the same row.
    let visible = line.rsplit("\x1b[1G\x1b[0K").next().unwrap_or(&line);
    let visible = visible.rsplit("\x1b[2K").next().unwrap_or(visible);
    let plain = ANSI.replace_all(visible, "");
    let line = plain.trim();
    let label = LABEL.find(line);
    if label.is_none() && (line.contains(',') || line.chars().any(char::is_whitespace)) {
        return Vec::new();
    }
    let urls = label.map_or(line, |m| &line[m.end()..]);
    let urls = urls.strip_suffix(") ...").unwrap_or(urls);
    // Remix appends the network address in parentheses. Webpack lists both
    // loopback families on one line. An unlabelled line must be just a listener.
    let urls = urls.split_once(" (").map_or(urls, |(local, _)| local);
    urls.split(',')
        .filter_map(|s| {
            let s = s.trim();
            let address = if let Some(host) = s.strip_prefix("tcp://").filter(|_| label.is_some()) {
                format!("http://{host}")
            } else if s.contains("://") {
                s.to_owned()
            } else {
                format!("http://{s}")
            };
            let local = align52_proto::dev_address(&address)?;
            if label.is_none() && !local.split_once("://")?.1.split_once('/')?.1.is_empty() {
                return None;
            }
            Some(local)
        })
        .collect()
}

impl Detector {
    pub(super) fn output(&mut self, bytes: &[u8], core: &Weak<RefCell<Core>>, project: ProjectId) {
        for &byte in bytes {
            if matches!(byte, b'\n' | b'\r') {
                if !self.overflow && !self.line.is_empty() {
                    for address in announcements(&self.line) {
                        self.probes.retain(|_, probe| !probe.finished());
                        if self.probes.len() < 32 && !self.probes.contains_key(&address) {
                            self.probes.insert(
                                address.clone(),
                                Probe::start(core.clone(), project, address, false),
                            );
                        }
                    }
                }
                self.line.clear();
                self.overflow = false;
            } else if self.line.len() < 4096 {
                self.line.push(byte);
            } else {
                self.overflow = true;
            }
        }
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Status {
    Pending,
    Up,
    Gone,
}
pub(crate) struct Probe {
    status: Rc<Cell<Status>>,
    pub(crate) address: String,
}
impl Probe {
    pub(crate) fn up(&self) -> bool {
        self.status.get() == Status::Up
    }
    fn finished(&self) -> bool {
        self.status.get() == Status::Gone
    }
    pub(crate) fn start(
        core: Weak<RefCell<Core>>,
        project: ProjectId,
        address: String,
        fixed: bool,
    ) -> Self {
        let status = Rc::new(Cell::new(Status::Pending));
        let weak = Rc::downgrade(&status);
        let target = address.clone();
        crate::serve::slow::spawn("preview.probe", async move {
            let mut attempts = 0;
            while weak.strong_count() > 0 {
                let up = answers(&target).await;
                let Some(state) = weak.upgrade() else { break };
                attempts += 1;
                let previous = state.get();
                let next = if up {
                    Status::Up
                } else if !fixed && (previous == Status::Up || attempts >= 4) {
                    Status::Gone
                } else {
                    Status::Pending
                };
                state.set(next);
                if (previous == Status::Up) != up
                    && let Some(service) = core.upgrade()
                {
                    service.borrow().plans.signal(project);
                }
                if next == Status::Gone {
                    break;
                }
                drop(state);
                tokio::time::sleep(Duration::from_secs(1)).await;
            }
        });
        Self { status, address }
    }
}
async fn answers(address: &str) -> bool {
    let authority = address
        .split_once("://")
        .unwrap()
        .1
        .split('/')
        .next()
        .unwrap();
    let (host, port) = authority.rsplit_once(':').unwrap();
    let hosts: &[&str] = match host {
        "localhost" => &["127.0.0.1", "::1"],
        "127.0.0.1" => &["127.0.0.1"],
        "[::1]" => &["::1"],
        _ => return false,
    };
    for host in hosts {
        if tokio::time::timeout(
            Duration::from_millis(400),
            tokio::net::TcpStream::connect((*host, port.parse::<u16>().unwrap())),
        )
        .await
        .is_ok_and(|v| v.is_ok())
        {
            return true;
        }
    }
    false
}
impl Terminals {
    pub(crate) fn servers(&self, project: ProjectId) -> Vec<DevServer> {
        let mut servers: Vec<_> = self
            .live
            .iter()
            .filter(|(_, l)| l.project == Some(project) && l.exited.is_none())
            .flat_map(|(id, l)| {
                l.detector
                    .probes
                    .values()
                    .filter(|p| p.up())
                    .map(|p| DevServer {
                        address: p.address.clone(),
                        terminal: Some(*id),
                    })
            })
            .collect();
        servers.sort_by(|a, b| (&a.address, a.terminal).cmp(&(&b.address, b.terminal)));
        servers
    }
}

#[cfg(unix)]
pub(crate) const INPUTS: &[&str] = &[
    "package.json",
    "pnpm-lock.yaml",
    "yarn.lock",
    "bun.lock",
    "bun.lockb",
    "package-lock.json",
    "Procfile",
    "manage.py",
    "bin/dev",
];

pub(crate) fn command(root: &Path) -> Option<Vec<String>> {
    if let Some(package) = read_small(&root.join("package.json"))
        .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
    {
        for script in ["dev", "start"] {
            if package["scripts"][script]
                .as_str()
                .is_some_and(|s| !s.trim().is_empty())
            {
                let manager = [
                    ("pnpm-lock.yaml", "pnpm"),
                    ("yarn.lock", "yarn"),
                    ("bun.lock", "bun"),
                    ("bun.lockb", "bun"),
                ]
                .into_iter()
                .find(|(lock, _)| root.join(lock).is_file())
                .map_or("npm", |(_, m)| m);
                return Some(if cfg!(windows) {
                    shell_command(&format!("{manager} run {script}"))
                } else {
                    vec![manager.into(), "run".into(), script.into()]
                });
            }
        }
    }
    if let Some(file) = read_small(&root.join("Procfile")) {
        let entries: Vec<_> = file
            .lines()
            .filter(|l| !l.trim_start().starts_with('#'))
            .filter_map(|l| l.split_once(':'))
            .filter(|(_, v)| !v.trim().is_empty())
            .collect();
        if let Some((_, cmd)) = entries.iter().find(|(k, _)| k.trim() == "web") {
            return Some(shell_command(cmd.trim()));
        }
    }
    if root.join("manage.py").is_file() {
        return Some(vec![
            if cfg!(windows) { "python" } else { "python3" }.into(),
            "manage.py".into(),
            "runserver".into(),
        ]);
    }
    root.join("bin/dev")
        .is_file()
        .then(|| vec!["./bin/dev".into()])
}
fn read_small(path: &Path) -> Option<String> {
    if !path.is_file() {
        return None;
    }
    let file = std::fs::File::open(path).ok()?;
    if !file.metadata().ok()?.is_file() {
        return None;
    }
    use std::io::Read;
    let mut s = String::new();
    file.take(1024 * 1024 + 1).read_to_string(&mut s).ok()?;
    (s.len() <= 1024 * 1024).then_some(s)
}
pub(crate) fn shell_command(command: &str) -> Vec<String> {
    if cfg!(windows) {
        vec![
            "cmd.exe".into(),
            "/D".into(),
            "/S".into(),
            "/C".into(),
            command.into(),
        ]
    } else {
        vec!["/bin/sh".into(), "-c".into(), command.into()]
    }
}
pub(crate) fn normalize(set: &mut ProjectSettings) -> Result<(), Error> {
    set.dev_command = set
        .dev_command
        .take()
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty());
    if let Some(cmd) = &set.dev_command
        && (cmd.len() > 4096 || cmd.contains(['\n', '\r', '\0']))
    {
        return Err(Error::new(
            Code::Invalid,
            "Enter a one-line dev server command.",
        ));
    }
    set.preview_address = set
        .preview_address
        .take()
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty())
        .map(|s| {
            align52_proto::dev_address(&s).ok_or_else(|| {
                Error::new(
                    Code::Invalid,
                    "Enter a local HTTP or HTTPS address with a port.",
                )
            })
        })
        .transpose()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn listener_banners_and_request_logs() {
        for (banner, expected) in [
            (
                "  ➜  \x1b[1mLocal\x1b[0m:   http://localhost:5173/",
                "http://localhost:5173/",
            ),
            (
                "   - Local:        http://localhost:3000",
                "http://localhost:3000/",
            ),
            (
                "┃ Local    http://localhost:4321/",
                "http://localhost:4321/",
            ),
            (
                "[remix-serve] http://localhost:3000 (http://192.168.1.30:3000)",
                "http://localhost:3000/",
            ),
            (
                "  ➜  Local:   http://127.0.0.1:5173/",
                "http://127.0.0.1:5173/",
            ), // SvelteKit's Vite listener
            (
                "  ➜ Local:    http://localhost:3000/",
                "http://localhost:3000/",
            ), // Nuxt
            (
                "Serving HTTP on 0.0.0.0 port 8000 (http://0.0.0.0:8000/) ...",
                "http://localhost:8000/",
            ),
            ("* Listening on http://[::1]:3000", "http://[::1]:3000/"),
            (
                "Starting development server at http://127.0.0.1:8000/",
                "http://127.0.0.1:8000/",
            ),
            (
                "⠙\x1b[1G\x1b[0K  ➜ Local: http://localhost:5173/",
                "http://localhost:5173/",
            ),
            (
                "ready - started server on 0.0.0.0:3000, url: http://localhost:3000",
                "http://localhost:3000/",
            ),
            (
                "* Listening on tcp://0.0.0.0:3000",
                "http://localhost:3000/",
            ),
            ("127.0.0.1:8081", "http://127.0.0.1:8081/"),
        ] {
            assert_eq!(announcements(banner.as_bytes()), [expected], "{banner}");
        }
        assert_eq!(
            announcements(
                b"<i> [webpack-dev-server] Loopback: http://localhost:8080/, http://[::1]:8080/"
            ),
            ["http://localhost:8080/", "http://[::1]:8080/"]
        );
        for line in [
            "GET http://localhost:8100/ 200",
            "Fetched http://127.0.0.1:8080/app.css",
            "http://localhost:9000/favicon.ico",
            "Local: http://192.168.1.8:8080",
            "http://localhost:8000@elsewhere.example",
            "Local: http://localhost:65536",
            "Local: http://localhost:0",
            "GET / HTTP/1.1",
            "downloaded assets, http://localhost:9000/",
            "curl http://localhost:1234",
        ] {
            assert!(announcements(line.as_bytes()).is_empty(), "{line}");
        }
    }

    #[test]
    fn project_command_order_and_lockfiles() {
        let root = align52_test_folder::root();
        let write = |name: &str, text: &str| std::fs::write(root.join(name), text).unwrap();
        assert_eq!(command(&root), None);
        std::fs::create_dir(root.join("bin")).unwrap();
        write("bin/dev", "");
        assert_eq!(command(&root).unwrap(), ["./bin/dev"]);
        write("manage.py", "");
        assert_eq!(command(&root).unwrap().last().unwrap(), "runserver");
        write("Procfile", "worker: jobs\nweb: bundle exec rails server\n");
        assert_eq!(
            command(&root).unwrap(),
            shell_command("bundle exec rails server")
        );
        for (scripts, script) in [
            (r#"{"scripts":{"start":"vite"}}"#, "start"),
            (r#"{"scripts":{"start":"vite","dev":"vite"}}"#, "dev"),
        ] {
            write("package.json", scripts);
            for (file, manager) in [
                ("package-lock.json", "npm"),
                ("bun.lock", "bun"),
                ("yarn.lock", "yarn"),
                ("pnpm-lock.yaml", "pnpm"),
            ] {
                write(file, "");
                let expected = if cfg!(windows) {
                    shell_command(&format!("{manager} run {script}"))
                } else {
                    vec![manager.into(), "run".into(), script.into()]
                };
                assert_eq!(command(&root), Some(expected));
            }
            for lock in [
                "package-lock.json",
                "bun.lock",
                "yarn.lock",
                "pnpm-lock.yaml",
            ] {
                std::fs::remove_file(root.join(lock)).unwrap();
            }
        }
    }
}
