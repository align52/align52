use align52_proto::{mux::*, rollout, target::*};
use std::io::{BufReader, ErrorKind, Read};

#[test]
fn frame_bounds_and_eof_are_decided_before_allocation() {
    let frame = Frame {
        channel: 0x0102_0304,
        kind: Kind::Data,
        payload: vec![0x80; MAX_PAYLOAD],
    };
    let mut wire = vec![];
    frame.write(&mut wire).unwrap();
    assert_eq!(&wire[..9], &[1, 2, 3, 4, 2, 0, 1, 0, 0]);
    assert_eq!(
        Frame::read(&wire[..]).unwrap().unwrap().payload,
        frame.payload
    );
    assert!(Frame::read(&[][..]).unwrap().is_none());
    for n in (1..=9).chain([wire.len() - 1]) {
        assert_eq!(
            Frame::read(&wire[..n]).err().unwrap().kind(),
            ErrorKind::UnexpectedEof
        );
    }
    for (channel, kind, len) in [
        (1u32, 99, 0u32),
        (1, 2, u32::MAX),
        (1, 2, 65537),
        (0, 1, 0),
        (1, 3, 1),
        (0, 2, 1),
        (1, 2, 0),
    ] {
        let header = [&channel.to_be_bytes()[..], &[kind], &len.to_be_bytes()].concat();
        assert_eq!(
            Frame::read(&header[..]).err().unwrap().kind(),
            ErrorKind::InvalidData
        );
    }
}

#[test]
fn controls_are_versioned_and_dial_has_its_own_kind() {
    let mut frame = Control::encode(Message::PortDial {
        channel: 7,
        port: 5173.try_into().unwrap(),
    })
    .unwrap();
    assert_eq!(frame.kind, Kind::PortDial);
    assert!(matches!(
        Control::decode(&frame).unwrap(),
        Message::PortDial { channel: 7, .. }
    ));
    frame.kind = Kind::Control;
    assert!(Control::decode(&frame).is_err());
    frame.payload = br#"{"v":2,"op":"hello","build":"x"}"#.to_vec();
    assert!(Control::decode(&frame).is_err());
    frame.payload = br#"{"v":1,"op":"run_command"}"#.to_vec();
    assert!(Control::decode(&frame).is_err());
}

#[test]
fn magic_lines_skip_noise_and_keep_pipelined_bytes() {
    let mut reader = BufReader::new(
        &b"profile text\nnear A52 READY\nA52 NEED linux aarch64 gz=1\r\nA52 READY\n\0\xff"[..],
    );
    assert_eq!(
        rollout::probe(&mut reader).unwrap(),
        rollout::Probe::NeedArm
    );
    assert_eq!(rollout::probe(&mut reader).unwrap(), rollout::Probe::Ready);
    let mut tail = vec![];
    reader.read_to_end(&mut tail).unwrap();
    assert_eq!(tail, [0, 255]);
    assert!(rollout::probe(&mut &vec![b'x'; 65537][..]).is_err());
    assert!(rollout::probe(&mut &b"A52 READY"[..]).is_err());
}

#[cfg(unix)]
#[test]
fn sheet_prompt_travels_in_a_frame_across_target_routes() {
    use std::process::{Command, Stdio};
    // Stand-ins consume exactly the flags of each carrier. SSH runs its single
    // remote command in a shell, while Docker and WSL exec the remaining words.
    let carrier = r#"
        case "$1" in
          ssh) until [ "$1" = -- ]; do shift; done
               [ "$2" = dev ] && exec sh -c "$3";;
          docker) [ "$2 $3 $4 $5" = "exec -i -- dev" ] || exit 2
                  shift 5; exec "$@";;
          wsl.exe) [ "$2 $3 $4" = "--distribution Ubuntu --exec" ] || exit 3
                   shift 4; exec "$@";;
          *) exec "$@";;
        esac"#;
    let prompt = format!("--'雪' \"Grüße\"\n{} ", "a".repeat(20_000));
    let capture = serde_json::json!({"source":"sheet","text":prompt,"strokes":[]});
    for hops in [
        vec![],
        vec![Hop::Ssh { host: "dev".into() }],
        vec![Hop::Docker {
            container: "dev".into(),
            runtime: Runtime::Docker,
        }],
        vec![Hop::Wsl {
            distro: "Ubuntu".into(),
        }],
    ] {
        let start = compose(&hops, &["cat".into()]).unwrap();
        let mut child = Command::new("sh")
            .args(["-ec", carrier, "carrier"])
            .args(start)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let input = child.stdin.take().unwrap();
        let frame = Frame {
            channel: 1,
            kind: Kind::Data,
            payload: serde_json::to_vec(&capture).unwrap(),
        };
        let writer = std::thread::spawn(move || frame.write(input));
        let out = child.wait_with_output().unwrap();
        writer.join().unwrap().unwrap();
        assert!(out.status.success());
        let data = Frame::read(out.stdout.as_slice()).unwrap().unwrap().payload;
        let decoded: serde_json::Value = serde_json::from_slice(&data).unwrap();
        assert_eq!(
            decoded["text"].as_str().unwrap().as_bytes(),
            prompt.as_bytes()
        );
    }
}

#[test]
fn only_ssh_needs_a_login_shell_and_wsl_is_outermost() {
    let odd = "-a 'b $c\\d".to_owned();
    let wsl = Hop::Wsl {
        distro: odd.clone(),
    };
    let ssh = Hop::Ssh {
        host: "user@build".into(),
    };
    let docker = Hop::Docker {
        container: odd.clone(),
        runtime: Runtime::Podman,
    };
    let kube = Hop::Kube {
        context: odd.clone(),
        namespace: odd.clone(),
        pod: odd.clone(),
        container: Some(odd.clone()),
    };
    let command = vec![
        "sh".into(),
        "-c".into(),
        r#"printf '%s' "$1""#.into(),
        "sh".into(),
        odd.clone(),
    ];
    assert_eq!(compose(&[], &command).unwrap(), command);
    let nested = compose(&[docker.clone(), kube.clone()], &command).unwrap();
    assert_eq!(&nested[..5], &["podman", "exec", "-i", "--", &odd]);
    assert!(nested.contains(&format!("pod/{odd}")));
    assert!(nested.contains(&format!("--container={odd}")));
    let argv = compose(&[wsl.clone(), ssh.clone(), docker, kube], &command).unwrap();
    assert_eq!(&argv[..4], &["wsl.exe", "--distribution", &odd, "--exec"]);
    assert_eq!(&argv[4..8], &["ssh", "-T", "-o", "ConnectTimeout=10"]);
    assert!(argv.contains(&"-oStrictHostKeyChecking=ask".into()));
    assert_eq!(&argv[argv.len() - 3..argv.len() - 1], &["--", "user@build"]);
    #[cfg(unix)]
    {
        let out = std::process::Command::new("sh")
            .args(["-c", &format!("printf '%s\\0' {}", argv.last().unwrap())])
            .output()
            .unwrap();
        assert!(out.status.success());
        assert_eq!(out.stdout, (nested.join("\0") + "\0").as_bytes());
        let two = compose(&[ssh.clone(), ssh.clone()], &command).unwrap();
        assert!(two.windows(2).any(|p| p == ["-J", "user@build"]));
        let executed = std::process::Command::new("sh")
            .arg("-c")
            .arg(two.last().unwrap())
            .output()
            .unwrap();
        assert!(executed.status.success());
        assert_eq!(executed.stdout, odd.as_bytes());
    }
    for host in ["", "-Fconfig", "name space", "x$HOME", "a'b", "a\n"] {
        assert!(compose(&[Hop::Ssh { host: host.into() }], &command).is_err());
    }
    assert!(compose(&[ssh, wsl], &command).is_err());
}
