//! Run only the selected runtime's fixed inventory command. Drop kills a
//! command on disconnect, timeout, or excess output.
use align52_proto::{
    mux::{self, Container, Control, ErrorCode, Frame, Message},
    target::Runtime,
};
use std::{process::Stdio, time::Duration};
use tokio::io::AsyncReadExt;

pub(super) async fn list(id: u32, runtime: Runtime) -> Frame {
    let result = tokio::time::timeout(Duration::from_secs(10), inventory(runtime)).await;
    let message = result
        .unwrap_or(Err(ErrorCode::Unavailable))
        .and_then(|containers| {
            Control::encode(Message::ContainerList { id, containers }).map_err(|_| ErrorCode::Busy)
        });
    message.unwrap_or_else(|code| {
        Control::encode(Message::Error {
            id: Some(id),
            channel: None,
            code,
        })
        .expect("fixed error fits")
    })
}

async fn inventory(runtime: Runtime) -> Result<Vec<Container>, ErrorCode> {
    let program = match runtime {
        Runtime::Docker => "docker",
        Runtime::Podman => "podman",
    };
    let mut command = tokio::process::Command::new(program);
    command.env_clear();
    for key in [
        "HOME",
        "PATH",
        "USER",
        "LOGNAME",
        "XDG_RUNTIME_DIR",
        "XDG_CONFIG_HOME",
    ] {
        if let Some(value) = std::env::var_os(key) {
            command.env(key, value);
        }
    }
    let mut child = command
        .args(["ps", "--format", "{{.ID}}\t{{.Names}}\t{{.Image}}"])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .stdout(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| ErrorCode::Unavailable)?;
    let mut bytes = vec![];
    child
        .stdout
        .take()
        .unwrap()
        .take(mux::MAX_PAYLOAD as u64 + 1)
        .read_to_end(&mut bytes)
        .await
        .map_err(|_| ErrorCode::Unavailable)?;
    if bytes.len() > mux::MAX_PAYLOAD {
        return Err(ErrorCode::Busy);
    }
    if !child.wait().await.is_ok_and(|s| s.success()) {
        return Err(ErrorCode::Unavailable);
    }
    std::str::from_utf8(&bytes)
        .map_err(|_| ErrorCode::Invalid)?
        .lines()
        .map(|line| {
            let mut fields = line.split('\t');
            let id = fields.next().unwrap();
            let name = fields.next().ok_or(ErrorCode::Invalid)?;
            let image = fields.next().ok_or(ErrorCode::Invalid)?;
            if id.is_empty() || name.is_empty() || image.is_empty() || fields.next().is_some() {
                return Err(ErrorCode::Invalid);
            }
            Ok(Container {
                id: id.into(),
                name: name.into(),
                image: image.into(),
            })
        })
        .collect()
}
