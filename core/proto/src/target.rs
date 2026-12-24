//! Laptop target descriptors. Only ssh serializes an argv for a login shell.
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Runtime {
    Docker,
    Podman,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Hop {
    Wsl {
        distro: String,
    },
    Ssh {
        host: String,
    },
    Docker {
        container: String,
        runtime: Runtime,
    },
    Kube {
        context: String,
        namespace: String,
        pod: String,
        container: Option<String>,
    },
}

#[derive(Serialize, Deserialize)]
pub struct Target {
    pub id: crate::Uuid,
    pub name: String,
    pub hops: Vec<Hop>,
}

// Fish treats a backslash before a quote or another backslash specially even
// inside single quotes. Put both characters outside quotes, escaped, so each
// ssh boundary survives both fish and POSIX login shells.
fn quote(word: &str) -> String {
    let mut result = String::from("'");
    for c in word.chars() {
        if matches!(c, '\'' | '\\') {
            result.extend(['\'', '\\', c, '\'']);
        } else {
            result.push(c);
        }
    }
    result.push('\'');
    result
}

/// C-shell login parsers process history and physical newlines even inside
/// single quotes. Give them one literal line. POSIX printf reconstructs the
/// already-quoted argv inside sh, without consuming the transport's stdin.
fn login_command(args: &[String]) -> Result<String, &'static str> {
    let line = args.iter().map(|s| quote(s)).collect::<Vec<_>>().join(" ");
    let line = if line.contains(['\n', '!']) {
        let mut packed = String::from(r#"sh -c 'exec sh -c "$(printf %b "$1")"' sh 'exec "#);
        for c in line.chars() {
            match c {
                '\n' => packed.push_str(r"\0012"),
                '!' => packed.push_str(r"\0041"),
                '\'' => packed.push_str(r"\0047"),
                '\\' => packed.push_str(r"\0134"),
                _ => packed.push(c),
            }
        }
        packed.push('\'');
        packed
    } else {
        line
    };
    // Each further SSH boundary can expand the quoting again. Linux limits
    // an individual exec argument to 128 KiB on a 4 KiB page system.
    if line.len() >= 128 * 1024 {
        Err("SSH command exceeds the argument limit")
    } else {
        Ok(line)
    }
}

fn name(s: &str) -> Result<&str, &'static str> {
    if s.is_empty() || s.chars().any(char::is_control) {
        Err("invalid hop name")
    } else {
        Ok(s)
    }
}

fn validate_host(host: &str) -> Result<(), &'static str> {
    if name(host)?.starts_with('-')
        || !host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-@:%[]".contains(&b))
    {
        return Err("invalid SSH destination");
    }
    Ok(())
}

/// The result is a program followed by individual OS arguments. Never pass it
/// to a local shell. A local target returns the supplied argv unchanged.
pub fn compose(hops: &[Hop], command: &[String]) -> Result<Vec<String>, &'static str> {
    if command.is_empty() || command[0].is_empty() || command.iter().any(|s| s.contains('\0')) {
        return Err("invalid command");
    }
    let mut args = command.to_vec();
    let mut end = hops.len();
    while end > 0 {
        end -= 1;
        let i = end;
        let hop = &hops[i];
        let mut prefix = match hop {
            Hop::Wsl { distro } if i == 0 => vec![
                "wsl.exe".into(),
                "--distribution".into(),
                name(distro)?.into(),
                "--exec".into(),
            ],
            Hop::Wsl { .. } => return Err("WSL must be the first hop"),
            Hop::Ssh { host } => {
                // SSH config may expand the destination in ProxyCommand. Only
                // admit host/alias, optional user and IPv6 spelling here.
                validate_host(host)?;
                let mut jumps = Vec::new();
                while end > 0 {
                    let Hop::Ssh { host: jump } = &hops[end - 1] else {
                        break;
                    };
                    validate_host(jump)?;
                    // OpenSSH parses unbracketed IPv6 in -J as a host and port.
                    let (user, address) = jump
                        .rsplit_once('@')
                        .map_or(("", jump.as_str()), |(u, h)| (&jump[..u.len() + 1], h));
                    jumps.push(if address.contains(':') && !address.starts_with('[') {
                        format!("{user}[{address}]")
                    } else {
                        jump.clone()
                    });
                    end -= 1;
                }
                jumps.reverse();
                args = vec![login_command(&args)?];
                let mut ssh = vec![
                    "ssh".into(),
                    "-T".into(),
                    "-o".into(),
                    "ConnectTimeout=10".into(),
                    "-oStrictHostKeyChecking=ask".into(),
                    "-oNumberOfPasswordPrompts=1".into(),
                    "-oControlPath=none".into(),
                    "-oClearAllForwardings=yes".into(),
                    "-oForwardAgent=no".into(),
                    "-oServerAliveInterval=15".into(),
                    "-oServerAliveCountMax=2".into(),
                ];
                if !jumps.is_empty() {
                    ssh.extend(["-J".into(), jumps.join(",")]);
                }
                ssh.extend(["--".into(), host.clone()]);
                ssh
            }
            Hop::Docker { container, runtime } => vec![
                match runtime {
                    Runtime::Docker => "docker",
                    Runtime::Podman => "podman",
                }
                .into(),
                "exec".into(),
                "-i".into(),
                "--".into(),
                name(container)?.into(),
            ],
            Hop::Kube {
                context,
                namespace,
                pod,
                container,
            } => {
                let mut a = vec![
                    "kubectl".into(),
                    format!("--context={}", name(context)?),
                    format!("--namespace={}", name(namespace)?),
                    "exec".into(),
                    "-i".into(),
                ];
                if let Some(c) = container {
                    a.push(format!("--container={}", name(c)?));
                }
                a.extend([format!("pod/{}", name(pod)?), "--".into()]);
                a
            }
        };
        prefix.append(&mut args);
        args = prefix;
    }
    Ok(args)
}
