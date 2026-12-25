mod common;
use align52_core::client::{self, Client};
use align52_proto::*;
use common::{Core, Folder, raw};
use serde_json::{Value, json};
use std::fs;

fn host(dir: &Folder, device: DeviceId) -> Client {
    Client::hello(
        client::connect(&dir.0).unwrap(),
        Hello {
            v: Versions(VERSION, VERSION),
            role: Role::Host,
            client: "test".into(),
            abilities: vec![],
            auth: Some(Auth::Device {
                device,
                key: Secret([7; 32]),
                register: Some(Register {
                    name: "places".into(),
                }),
            }),
        },
    )
    .unwrap()
    .unwrap()
}
fn ok(c: &mut Client, name: &str, args: Value) -> Value {
    match raw(c, name, args) {
        Outcome::Ok(v) => v,
        Outcome::Err(e) => panic!("{name}: {e:?}"),
    }
}
#[test]
fn frozen_transfer_preserves_the_old_board_and_rechecks_before_publish() {
    use align52_proto::board::BoardAsset;
    use sha2::{Digest, Sha256};
    let a = Folder::new("source");
    let b = Folder::new("recipient");
    let source = Core::start(&a);
    let recipient = Core::start(&b);
    let device = DeviceId::mint();
    let mut old = host(&a, device);
    let mut new = host(&b, device);
    let (main, copy) = (a.0.join("main"), b.0.join("copy"));
    let (owner, runner) = (ProjectId::mint(), ProjectId::mint());
    let (from, to) = (Uuid::nil(), Uuid::new_v4());
    let project = Uuid::new_v4();
    for (client, id, path) in [(&mut old, owner, &main), (&mut new, runner, &copy)] {
        fs::create_dir(path).unwrap();
        ok(client, "project.add", json!({"id":id, "folder":path}));
        fs::create_dir_all(path.join(".align52/project/pages")).unwrap();
    }
    let file = "pages/example";
    let dest = copy.join(".align52/project").join(file);
    fs::write(main.join(".align52/project").join(file), "verified").unwrap();
    fs::write(&dest, "previous").unwrap();
    let members = json!([
        {"target":from,"project_id":owner,"checkout":common::known_folder(&main)},
        {"target":to,"project_id":runner,"checkout":common::known_folder(&copy)}
    ]);
    let movement =
        json!({"project":project,"transfer":Uuid::new_v4(),"epoch":1,"from":from,"to":to});
    let step = |args: Value| {
        let mut op = movement.clone();
        op.as_object_mut()
            .unwrap()
            .extend(args.as_object().unwrap().clone());
        op
    };
    let name = "remote.board_transfer";
    let send = |c: &mut Client, args| ok(c, name, step(args));
    for (client, id, target) in [(&mut old, owner, from), (&mut new, runner, to)] {
        ok(
            client,
            "remote.project_bind",
            json!({"project":project,"epoch":1,"owner":from,"member_target":target,"members":members,"project_id":id,"owner_project_id":owner}),
        );
        send(client, json!({"step":"freeze"}));
    }
    let level = send(&mut old, json!({"step":"level"}));
    send(&mut new, json!({"step":"set_level","level":level}));
    let entries: Vec<BoardAsset> =
        serde_json::from_value(send(&mut old, json!({"step":"manifest"}))).unwrap();
    assert!(entries.iter().any(|e| e.path == file));
    let digest: String = Sha256::digest(serde_json::to_vec(&entries).unwrap())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    for asset in entries {
        let bytes = send(
            &mut old,
            json!({"step":"read","file":asset,"offset":Offset::ZERO}),
        );
        send(
            &mut new,
            json!({"step":"write","file":asset,"bytes":bytes,"offset":Offset::ZERO}),
        );
    }
    assert!(matches!(
        raw(
            &mut new,
            name,
            step(json!({"step":"verify","digest":"wrong"}))
        ),
        Outcome::Err(_)
    ));
    assert_eq!(fs::read_to_string(&dest).unwrap(), "previous");
    for action in ["verify", "install", "install"] {
        send(&mut new, json!({"step":action,"digest":digest}));
    }
    assert_eq!(fs::read_to_string(&dest).unwrap(), "verified");
    fs::write(&dest, "altered").unwrap();
    assert!(matches!(
        raw(&mut new, name, step(json!({"step":"publish"}))),
        Outcome::Err(_)
    ));
    fs::write(&dest, "verified").unwrap();
    for action in ["publish", "release"] {
        for client in [&mut new, &mut old] {
            send(client, json!({"step":action}));
        }
    }
    assert_eq!(fs::read_to_string(&dest).unwrap(), "verified");
    drop((old, new));
    source.stop();
    recipient.stop();
}

#[test]
fn folders_share_policy_but_keep_their_own_launch_choices_and_files() {
    let dir = Folder::new("places");
    let core = Core::start(&dir);
    let device = DeviceId::mint();
    let mut c = host(&dir, device);
    let owner = ProjectId::mint();
    let bench = ProjectId::mint();
    let main = dir.0.join("main");
    let extra = dir.0.join("bench");
    fs::create_dir(&main).unwrap();
    let target = Uuid::nil();
    let board = Uuid::new_v4();
    let mut members = vec![];
    for (id, path, create) in [(owner, &main, false), (bench, &extra, true)] {
        assert_eq!(
            ok(
                &mut c,
                "project.add",
                json!({"id":id,"folder":path,"create":create})
            ),
            json!(id)
        );
        members
            .push(json!({"target":target,"project_id":id,"checkout":common::known_folder(path)}));
    }
    fs::write(extra.join("keep"), "mine").unwrap();
    let folder = json!({"project_id":bench,"set":{"isolate":"never","dev_command":" npm run dev ","preview_address":"http://localhost:5173"}});
    let settings = ok(&mut c, "settings.folder", folder);
    assert_eq!(settings["settings"]["dev_command"], "npm run dev");
    assert_eq!(settings["settings"]["isolate"], "never");
    let bind = |id| json!({"project":board,"epoch":1,"owner":target,"member_target":target,"members":members,"project_id":id,"owner_project_id":owner});
    for id in [bench, owner] {
        ok(&mut c, "remote.project_bind", bind(id));
    }
    let shared = json!({"board_level":"remind","sandbox_network":"none"});
    ok(
        &mut c,
        "settings.shared",
        json!({"project_id":owner,"set":shared}),
    );
    assert!(matches!(
        raw(
            &mut c,
            "settings.shared",
            json!({"project_id":bench,"set":shared})
        ),
        Outcome::Err(_)
    ));
    drop(c);
    core.stop();

    let core = Core::start(&dir);
    let mut c = host(&dir, device);
    for id in [owner, bench] {
        ok(&mut c, "remote.project_bind", bind(id));
        assert_eq!(
            ok(&mut c, "settings.shared", json!({"project_id":id})),
            shared
        );
    }
    assert!(
        ok(&mut c, "settings.folder", json!({"project_id":owner}))["settings"]["dev_command"]
            .is_null()
    );
    assert_eq!(
        ok(&mut c, "settings.folder", json!({"project_id":bench})),
        settings
    );
    let clear = json!({"project_id":bench,"set":{"isolate":"always","dev_command":null,"preview_address":null}});
    assert_eq!(
        ok(&mut c, "settings.folder", clear.clone())["settings"],
        clear["set"]
    );
    let unbind = |id| json!({"project":board,"epoch":1,"folders":[id]});
    for (client, id) in [(&mut core.device(), bench), (&mut c, owner)] {
        assert!(matches!(
            raw(client, "remote.project_unbind", unbind(id)),
            Outcome::Err(_)
        ));
    }
    let mut check = unbind(bench);
    check["check_only"] = json!(true);
    ok(&mut c, "remote.project_unbind", check);
    assert_eq!(
        ok(&mut c, "settings.shared", json!({"project_id":bench})),
        shared
    );
    ok(&mut c, "remote.project_unbind", unbind(bench));
    assert_eq!(fs::read_to_string(extra.join("keep")).unwrap(), "mine");
    assert_eq!(
        ok(
            &mut c,
            "project.add",
            json!({"id":ProjectId::mint(),"folder":extra})
        ),
        json!(bench)
    );
    assert_ne!(
        ok(&mut c, "settings.shared", json!({"project_id":bench})),
        shared
    );
    assert_eq!(
        ok(&mut c, "settings.shared", json!({"project_id":owner})),
        shared
    );
    ok(&mut c, "remote.project_bind", bind(bench));
    let program = if cfg!(windows) { "cmd.exe" } else { "/bin/cat" };
    let terminal = TerminalId::mint();
    ok(
        &mut c,
        "terminal.open",
        json!({"id":terminal,"start":{"project":bench,"argv":[program]},"cols":80,"rows":25,"credit":1024}),
    );
    let Outcome::Err(e) = raw(&mut c, "remote.project_unbind", unbind(bench)) else {
        panic!("took out a running terminal")
    };
    assert_eq!(e.message, "Sessions are still running here.");
    assert_eq!(
        ok(&mut c, "settings.shared", json!({"project_id":bench})),
        shared
    );
    ok(&mut c, "terminal.stop", json!({"id":terminal}));
}

#[test]
fn git_counts_use_local_refs_without_fetching() {
    let dir = Folder::new("place-git");
    let path = dir.0.join("repo");
    fs::create_dir(&path).unwrap();
    let git = |args: &[&str]| {
        assert!(
            std::process::Command::new("git")
                .current_dir(&path)
                .args([
                    "-c",
                    "user.name=Test",
                    "-c",
                    "user.email=test@example.invalid",
                    "-c",
                    "commit.gpgsign=false"
                ])
                .args(args)
                .status()
                .unwrap()
                .success()
        )
    };
    git(&["init", "-q", "-b", "main"]);
    git(&["commit", "-qm", "root", "--allow-empty"]);
    git(&["branch", "bench"]);
    git(&["commit", "-qm", "main", "--allow-empty"]);
    git(&["switch", "-q", "bench"]);
    git(&["branch", "--set-upstream-to=main"]);
    git(&["commit", "-qm", "one", "--allow-empty"]);
    git(&["commit", "-qm", "two", "--allow-empty"]);
    let core = Core::start(&dir);
    let mut c = core.device();
    let id = ok(
        &mut c,
        "project.add",
        json!({"id":ProjectId::mint(),"folder":path}),
    );
    let info = ok(&mut c, "settings.folder", json!({"project_id":id}));
    assert_eq!(info["branch"], "bench");
    assert_eq!(info["ahead"], 2);
    assert_eq!(info["behind"], 1);
}

#[cfg(unix)]
#[cfg(unix)]
#[test]
fn only_the_host_can_manage_a_machine_sandbox_and_a_stopped_runtime_has_no_side_effects() {
    use std::os::unix::fs::PermissionsExt;
    let dir = Folder::new("place-probe");
    // Made-up runtimes in the home of the core, where they are looked for first: a real one of this
    // computer is never asked, and could not be hidden by a PATH.
    let bin = dir.0.join("home/.local/bin");
    fs::create_dir_all(&bin).unwrap();
    for name in ["docker", "podman"] {
        let path = bin.join(name);
        fs::write(
            &path,
            format!("#!/bin/sh\necho \"{name} $1\" >> \"$HOME/asked\"\nexit 1\n"),
        )
        .unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o700)).unwrap();
    }
    // The Linux remote service reads a login shell, whose system profile names the real ones' folder first.
    fs::write(
        dir.0.join("home/.profile"),
        "export PATH=\"$HOME/.local/bin:$PATH\"\n",
    )
    .unwrap();
    let core = Core::start_env(
        &dir,
        &[],
        &[("PATH", "/usr/bin:/bin"), ("ALIGN52_REMOTE_SERVICE", "1")],
    );
    let name = "remote.place_sandbox";
    assert!(
        matches!(raw(&mut core.device(),name,json!({})),Outcome::Err(e) if e.code==Code::Denied)
    );
    let mut c = host(&dir, DeviceId::mint());
    let said = ok(&mut c, name, json!({}));
    assert_eq!(
        (&said["runtime"], &said["running"]),
        (&json!("docker"), &json!(false))
    );
    assert!(!dir.0.join("machine-sandboxes").exists());
    let start = json!({"id":Uuid::new_v4(),"project_id":ProjectId::mint(),"image":"debian:bookworm","network":"providers"});
    {
        let mut bad = start.clone();
        bad["source"] = json!(ProjectId::mint());
        assert!(matches!(
            raw(&mut c, name, json!({"start":bad})),
            Outcome::Err(_)
        ));
    }
    assert!(
        matches!(raw(&mut c,name,json!({"start":start})),Outcome::Err(e) if e.message=="Docker unavailable")
    );
    // It was asked whether it runs, and nothing else.
    let asked = fs::read_to_string(dir.0.join("home/asked")).unwrap();
    assert!(
        asked
            .lines()
            .all(|line| ["docker version", "podman info"].contains(&line)),
        "{asked}"
    );
    drop(c);
    core.stop();
    let core = Core::start_env(
        &dir,
        &[],
        &[("ALIGN52_SANDBOX", "1"), ("ALIGN52_REMOTE_SERVICE", "1")],
    );
    let mut c = host(&dir, DeviceId::mint());
    assert!(matches!(raw(&mut c,name,json!({})),Outcome::Err(e) if e.code==Code::Denied));
    drop(c);
    core.stop();
}

#[cfg(unix)]
#[test]
fn a_sandbox_core_binds_a_runner_and_a_live_terminal_prevents_its_removal() {
    let dir = Folder::new("place-child");
    let work = dir.0.join("work");
    fs::create_dir(&work).unwrap();
    let core = Core::start_env(
        &dir,
        &[],
        &[("ALIGN52_SANDBOX", "1"), ("ALIGN52_REMOTE_SERVICE", "1")],
    );
    let mut c = host(&dir, DeviceId::mint());
    let owner = ProjectId::mint();
    let folder = ProjectId::mint();
    let child = Uuid::new_v4();
    let project = Uuid::new_v4();
    ok(&mut c, "project.add", json!({"id":folder,"folder":work}));
    ok(
        &mut c,
        "put",
        json!({"c":"projects","id":folder,"patch":{"isolate":"never"}}),
    );
    let members = json!([
        {"target": Uuid::nil(), "project_id":owner,"checkout":"/projects/tapped"},
        {"target":child,"project_id":folder,"checkout":work.canonicalize().unwrap()}
    ]);
    ok(
        &mut c,
        "remote.project_bind",
        json!({"project":project,"epoch":1,"owner":Uuid::nil(),
        "member_target":child,"members":members,"project_id":folder,"owner_project_id":owner}),
    );
    let pending = json!({"settle":false,"project":project,"epoch":1,"project_id":folder});
    assert_eq!(ok(&mut c, "remote.board_pending", pending), json!([]));
    let check = json!({"project":project,"epoch":1,"folders":[folder],"check_only":true});
    ok(&mut c, "remote.project_unbind", check.clone());
    let terminal = TerminalId::mint();
    ok(
        &mut c,
        "terminal.open",
        json!({"id":terminal,"start":{"project":folder,"argv":["/bin/cat"]},"cols":80,"rows":25,"credit":1024}),
    );
    assert!(
        matches!(raw(&mut c,"remote.project_unbind",check),Outcome::Err(e) if e.code==Code::Busy)
    );
    ok(&mut c, "terminal.stop", json!({"id":terminal}));
    drop(c);
    core.stop();
}

#[cfg(unix)]
#[test]
#[ignore = "scripts/remote-bench/place-sandbox.py supplies the isolated local Docker runtime"]
fn machine_sandbox_copies_reviews_and_settles_on_its_parent() {
    use align52_core::sandbox::{container, signin};
    use align52_proto::target::Runtime;
    use std::{process::Command, time::Duration};
    let prefix = container::name_prefix();
    assert!(prefix.starts_with("a52dev-") && prefix.len() > 12);
    assert!(
        std::env::var("DOCKER_HOST")
            .unwrap()
            .starts_with("unix:///")
    );
    let docker =
        |args: &[&str]| container::run_cmd("docker", args, Duration::from_secs(30)).unwrap();
    let data = Folder(
        tempfile::Builder::new()
            .prefix("sb")
            .tempdir_in(std::env::var("TMPDIR").unwrap())
            .unwrap()
            .keep(),
    );
    let repo = data.0.join("tapped-bench");
    fs::create_dir(&repo).unwrap();
    let bind = format!("{}:/project", repo.display());
    let machine = format!("{prefix}devbox");
    docker(&[
        "run",
        "--rm",
        "--pull=never",
        "--network=none",
        "--name",
        &machine,
        "-v",
        &bind,
        "debian:bookworm",
        "sh",
        "-ec",
        "printf 'from devbox\n' >/project/source",
    ]);
    let git = |args: &[&str]| {
        let out = Command::new("git")
            .current_dir(&repo)
            .args([
                "-c",
                "user.name=Bench",
                "-c",
                "user.email=bench@localhost",
                "-c",
                "commit.gpgsign=false",
            ])
            .args(args)
            .output()
            .unwrap();
        assert!(out.status.success(), "git failed");
        String::from_utf8(out.stdout).unwrap()
    };
    git(&["init", "-b", "bench"]);
    git(&["add", "source"]);
    git(&["commit", "-m", "Devbox source"]);
    fs::write(repo.join("unstaged"), "outside").unwrap();
    let run = || {
        Core::start_patient(
            &data,
            &[],
            &[("ALIGN52_REMOTE_SERVICE", "1")],
            Duration::from_secs(180),
        )
    };
    let core = run();
    let device = DeviceId::mint();
    let mut c = host(&data, device);
    let name = "remote.place_sandbox";
    let project = ProjectId::mint();
    let source = ProjectId::mint();
    ok(&mut c, "project.add", json!({"id":source,"folder":repo}));
    assert_eq!(ok(&mut c, name, json!({}))["runtime"], "docker");
    for (keep, image) in [(true, "debian:bookworm"), (false, "alpine:3")] {
        let id = Uuid::new_v4();
        let start =
            json!({"id":id,"project_id":project,"source":source,"image":image,"network":"none"});
        let reply = ok(&mut c, name, json!({"start":start}));
        let sandbox = reply["container"].as_str().unwrap();
        assert!(sandbox.starts_with(&prefix));
        let summary = &reply["result"]["sandbox"];
        assert_eq!(summary["id"], json!(id));
        assert_eq!(summary["image"], image);
        assert_eq!(summary["network"], "none");
        assert_eq!(summary["destination"], "bench");
        assert_eq!(
            docker(&[
                "inspect",
                "--format",
                "{{.HostConfig.NetworkMode}}",
                sandbox
            ]),
            b"none\n"
        );
        docker(&[
            "exec",
            sandbox,
            "sh",
            "-ec",
            r#"test "$PWD" = /work
test "$(cat source)" = 'from devbox'
test ! -e unstaged
test ! -e /var/run/docker.sock
test "$ALIGN52_SANDBOX" = 1
test -z "${ALIGN52_TOKEN-}"
printf '%s\n' "$1" > change"#,
            "bench",
            if keep { "kept" } else { "discarded" },
        ]);
        let request =
            |action: Value| json!({"manage":{"id":id,"project_id":project,"action":action}});
        assert!(
            matches!(raw(&mut c, name, request(json!({"kind":"cancel_sign_in"}))),Outcome::Err(e) if e.code==Code::Invalid)
        );
        let mut wrong = request(json!({"kind":"read"}));
        wrong["manage"]["project_id"] = json!(source);
        assert!(matches!(raw(&mut c,name,wrong),Outcome::Err(e) if e.code==Code::Denied));
        assert!(
            matches!(raw(&mut c,name,request(json!({"kind":"settle","keep":false}))),Outcome::Err(e) if e.code==Code::Busy)
        );
        let title = ok(
            &mut c,
            name,
            request(json!({"kind":"title","title":"try upgrade"})),
        );
        assert_eq!(title["result"]["sandbox"]["title"], "try upgrade");
        let end = ok(&mut c, name, request(json!({"kind":"end"})));
        assert_eq!(end["result"]["sandbox"]["state"], "awaiting_settle");
        assert_eq!(end["result"]["sandbox"]["files"], 1);
        assert!(!container::container_running(Runtime::Docker, sandbox));
        let reply = ok(&mut c, name, request(json!({"kind":"diff","offset":0})));
        let diff: Value = serde_json::from_str(reply["result"]["part"].as_str().unwrap()).unwrap();
        assert_eq!(diff["files"][0]["path"], "change");
        assert!(
            diff["diff"]
                .as_str()
                .unwrap()
                .contains(if keep { "+kept" } else { "+discarded" })
        );
        let result = ok(&mut c, name, request(json!({"kind":"settle","keep":keep})));
        assert_eq!(
            result["result"]["outcome"],
            if keep { "kept" } else { "discarded" }
        );
        assert_eq!(fs::read_to_string(repo.join("change")).unwrap(), "kept\n");
        assert_eq!(
            fs::read_to_string(repo.join("unstaged")).unwrap(),
            "outside"
        );
        assert!(ok(&mut c, name, request(json!({"kind":"read"})))["result"]["sandbox"].is_null());
    }
    let id = Uuid::new_v4();
    let start = json!({"id":id,"project_id":project,"image":"debian:bookworm","network":"none"});
    let reply = ok(&mut c, name, json!({"start":start}));
    let sandbox = reply["container"].as_str().unwrap();
    assert!(sandbox.starts_with(&prefix));
    docker(&["exec", sandbox, "sh", "-ec", "test ! -e /work/source"]);
    drop(c);
    core.stop();
    let core = run();
    let mut c = host(&data, device);
    let manage =
        |kind: &str| json!({"manage":{"id":id,"project_id":project,"action":{"kind":kind}}});
    assert_eq!(
        ok(&mut c, name, manage("read"))["result"]["sandbox"]["state"],
        "running"
    );
    docker(&["stop", "--time", "1", sandbox]);
    assert!(ok(&mut c, name, manage("read"))["result"]["sandbox"].is_null());
    assert!(ok(&mut c, name, manage("end"))["result"]["sandbox"].is_null());
    drop(c);
    core.stop();

    // Exercise the real kept-volume preparation separately, without running a
    // coding agent, admitting any egress or reading a person's credentials.
    let agent = signin::Agent::Codex;
    let (user, _) =
        container::resolve_image_user(Runtime::Docker, "debian:bookworm", "bench").unwrap();
    let volume = agent.volume(&prefix);
    let mount = format!("{volume}:/kept:nocopy");
    for (project, script) in [
        ("tapped", "touch /kept/auth.json"),
        ("loom", "test -f /kept/auth.json"),
    ] {
        let kept = signin::prepare(Runtime::Docker, &data.0, "bench", &[agent], &user, project);
        assert_eq!(kept.mounts.len(), 1);
        assert_eq!(kept.mounts[0].volume, volume);
        assert_eq!(kept.made.len(), usize::from(project == "tapped"));
        docker(&[
            "run",
            "--rm",
            "--pull=never",
            "--name",
            &format!("{prefix}{project}"),
            "--network=none",
            "-v",
            &mount,
            "debian:bookworm",
            "sh",
            "-ec",
            script,
        ]);
    }
    signin::remove(Runtime::Docker, &data.0, agent).unwrap();
}
