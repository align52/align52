//! “The workspace” and “The code registry”: drive the same service calls as
//! a window with Map code and ten terminals open. Count only the service.
mod common;
use align52_core::client::{self, Client};
use align52_proto::*;
use common::{Core, EXE, Folder, Scene};
use std::{fs, path::Path, process::Command, time::Duration};

#[cfg(target_os = "macos")]
fn handles(pid: u32) -> usize {
    // proc_pidinfo without a buffer estimates and rounds up. Count the bytes
    // actually returned into a buffer larger than this test's asserted cap.
    let mut buf = [std::mem::MaybeUninit::<libc::proc_fdinfo>::uninit(); 8192];
    let used = unsafe {
        libc::proc_pidinfo(
            pid as i32,
            libc::PROC_PIDLISTFDS,
            0,
            buf.as_mut_ptr().cast(),
            size_of_val(&buf) as i32,
        )
    };
    assert!(used > 0, "{}", std::io::Error::last_os_error());
    used as usize / size_of::<libc::proc_fdinfo>()
}
#[cfg(target_os = "linux")]
fn handles(pid: u32) -> usize {
    fs::read_dir(format!("/proc/{pid}/fd")).unwrap().count()
}
#[cfg(windows)]
fn handles(pid: u32) -> usize {
    use windows_sys::Win32::{
        Foundation::CloseHandle,
        System::Threading::{
            GetProcessHandleCount, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
        },
    };
    let mut count = 0;
    // SAFETY: the query handle is owned here, and count is writable.
    unsafe {
        let p = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        assert!(!p.is_null());
        let result = GetProcessHandleCount(p, &mut count);
        CloseHandle(p);
        assert_ne!(result, 0);
    }
    count as usize
}

#[cfg(unix)]
fn limit(command: &mut Command, soft: libc::rlim_t, hard: Option<libc::rlim_t>) {
    use std::os::unix::process::CommandExt;
    // Change only the child's limits between fork and exec.
    unsafe {
        command.pre_exec(move || {
            let mut lim = libc::rlimit {
                rlim_cur: 0,
                rlim_max: 0,
            };
            if libc::getrlimit(libc::RLIMIT_NOFILE, &mut lim) != 0 {
                return Err(std::io::Error::last_os_error());
            }
            lim.rlim_cur = soft;
            if let Some(hard) = hard {
                lim.rlim_max = hard;
            }
            if libc::setrlimit(libc::RLIMIT_NOFILE, &lim) != 0 {
                return Err(std::io::Error::last_os_error());
            }
            Ok(())
        });
    }
}

// PTY startup and asynchronous plan reads use temporary descriptors. For
// per-session costs, compare the resting counts after those have closed.
fn resting(pid: u32) -> usize {
    (0..8)
        .map(|_| {
            std::thread::sleep(Duration::from_millis(25));
            handles(pid)
        })
        .min()
        .unwrap()
}

fn ok<C: Call>(c: &mut Client, args: &C::Args) -> C::Result {
    c.call::<C>(args).unwrap().unwrap()
}
fn open_terminal(c: &mut Client, id: ProjectId, argv: Vec<String>) {
    c.opened::<call::TerminalOpen>(
        &OpenTerminal {
            id: TerminalId::mint(),
            start: Some(StartTerminal {
                project: Some(id),
                argv,
                title: None,
                agent: None,
            }),
            cols: 80,
            rows: 24,
            from: None,
            credit: 4096,
        },
        4096,
        false,
    )
    .unwrap()
    .unwrap();
}
fn large_tree(root: &Path) {
    fs::create_dir_all(root).unwrap();
    assert!(
        Command::new("git")
            .arg("-C")
            .arg(root)
            .args(["init", "-q"])
            .status()
            .unwrap()
            .success()
    );
    fs::write(root.join(".gitignore"), "/scratch-cache/\n").unwrap();
    let groups = [
        ".git/test",
        "node_modules",
        "target",
        ".claude/worktrees/x",
        ".codex",
        "output",
        "scratch-cache",
        "vendor/copy",
        "notes",
    ];
    // The parent index can still contain a path that is now another working copy.
    fs::create_dir_all(root.join("vendor/copy")).unwrap();
    fs::write(root.join("vendor/copy/other.rs"), "fn other() {}").unwrap();
    assert!(
        Command::new("git")
            .arg("-C")
            .arg(root)
            .args(["add", "vendor/copy/other.rs"])
            .status()
            .unwrap()
            .success()
    );
    fs::create_dir(root.join("vendor/copy/.git")).unwrap();
    for i in 0..3000 {
        let folder = root.join(groups[i % groups.len()]).join(i.to_string());
        fs::create_dir_all(&folder).unwrap();
        for n in 0..(if i < 2000 { 7 } else { 6 }) {
            fs::write(folder.join(format!("{n}.txt")), b"x").unwrap();
        }
    }
    fs::create_dir_all(root.join("src")).unwrap();
    fs::write(root.join("src/clock.rs"), "fn clock() {}").unwrap();
}

#[test]
fn a_large_project_leaves_room_for_the_board_and_terminals() {
    let data = Folder::new("tt-fds");
    let root = data.0.join("app");
    large_tree(&root);
    #[allow(unused_mut)]
    let mut cmd = client::serve_command(Path::new(EXE), &data.0);
    #[cfg(unix)]
    limit(&mut cmd, 256, None);
    let agent_path = common::path_with(&common::agents(&data.0));
    let core = Core::start_command(
        cmd,
        &data.0,
        &[],
        &[("PATH", &agent_path)],
        Duration::from_secs(240),
    );
    let pid = core.pid();
    let base = resting(pid);
    let (stop, stopped) = std::sync::mpsc::channel::<()>();
    let sampler = std::thread::spawn(move || {
        let mut high = 0;
        while stopped.recv_timeout(Duration::from_millis(10))
            == Err(std::sync::mpsc::RecvTimeoutError::Timeout)
        {
            high = high.max(handles(pid));
        }
        high
    });
    let mut s = Scene::in_folder(core, data, &root, "fixture");
    let id = s.project;
    let mut reader = s.core.device();
    let index = ok::<call::PagesList>(
        &mut reader,
        &ListPages {
            canvas: None,
            project_id: Some(id),
            since: None,
            cursor: None,
        },
    );
    assert!(index.pages.is_empty());
    let project = resting(pid);
    let mut peak = project;
    let before_window = resting(pid);
    let mut window = s.core.watch();
    let with_window = resting(pid);
    let mut one = 0;
    for n in 0..10 {
        let argv = vec![EXE.to_owned(), "fixture-terminal".into(), "serve".into()];
        #[cfg(unix)]
        let argv = if n == 0 {
            let mut wrapped = vec![
                "/bin/sh".into(),
                "-c".into(),
                r#"ulimit -n > "$1"; shift; exec "$@""#.into(),
                "probe".into(),
                s.data.0.join("limit").to_string_lossy().into_owned(),
            ];
            wrapped.extend(argv);
            wrapped
        } else {
            argv
        };
        open_terminal(&mut window.c, id, argv);
        if n == 0 {
            one = resting(pid);
        }
        peak = peak.max(handles(pid));
    }
    let ten = resting(pid);
    let thought = s.capture("wait");
    s.w.until("the fixture agent owns its terminal", |m| {
        m.thought(thought)
            .session_id
            .and_then(|id| m.session(id).terminal_id)
            .is_some()
    });
    std::thread::sleep(Duration::from_millis(350));
    let session = resting(pid);
    drop(stop);
    peak = peak.max(session).max(sampler.join().unwrap());
    #[cfg(unix)]
    {
        let probe = s.data.0.join("limit");
        let deadline = std::time::Instant::now() + Duration::from_secs(10);
        let soft = loop {
            if let Ok(raw) = fs::read_to_string(&probe)
                && raw.ends_with('\n')
                && let Ok(value) = raw.trim().parse::<u64>()
            {
                break value;
            }
            assert!(
                std::time::Instant::now() < deadline,
                "timed out waiting for {}",
                probe.display()
            );
            std::thread::sleep(Duration::from_millis(10));
        };
        let mut inherited = libc::rlimit {
            rlim_cur: 0,
            rlim_max: 0,
        };
        assert_eq!(
            unsafe { libc::getrlimit(libc::RLIMIT_NOFILE, &mut inherited) },
            0
        );
        assert_eq!(soft, inherited.rlim_max.min(4096));
        println!("service soft limit after starting at 256: {soft}");
    }
    println!(
        "handles: base={base} project={project} before_window={before_window} window={with_window} first_terminal={one} ten_terminals={ten} with_agent={session} sampled_peak={peak}"
    );
    assert!(peak < if cfg!(windows) { 400 } else { 160 }, "peak {peak}");
    drop(reader);
    s.core.stop();
}

#[test]
fn a_board_reader_observes_external_changes_and_can_move_its_project() {
    let data = Folder::new("pages-move");
    let project = Folder::new("board");
    let root = project.0.join("project");
    fs::create_dir_all(root.join(".align52/project/pages")).unwrap();
    // Start from inside the project, as a CLI starting its own core may do.
    let relative_data = Path::new("../..").join(data.0.file_name().unwrap());
    let mut serve = client::serve_command(Path::new(EXE), &relative_data);
    serve.current_dir(&root);
    let core = Core::start_command(serve, &data.0, &[], &[], Duration::from_secs(30));
    let mut s = Scene::in_folder(core, data, &root, "fixture");
    let mut list = ListPages {
        canvas: None,
        project_id: Some(s.project),
        since: None,
        cursor: None,
    };
    let empty = s.w.ok::<call::PagesList>(&list);
    assert!(empty.preview.is_none());
    list.since = Some(empty.version);
    let waiting = s.w.send::<call::PagesList>(&list);
    s.w.sync();
    fs::write(root.join("Procfile"), "web: app serve\r\n").unwrap();
    let changed = s.w.reply::<call::PagesList>(waiting).unwrap();
    assert!(
        changed
            .preview
            .unwrap()
            .command
            .unwrap()
            .iter()
            .any(|arg| arg == "app serve")
    );
    list.since = Some(changed.version);
    let moved = project.0.join("renamed");
    fs::rename(&root, &moved).unwrap();
    assert_eq!(
        s.w.call::<call::PagesList>(&list).unwrap_err().code,
        align52_proto::call::Code::Gone
    );
    list.since = None;
    assert_eq!(
        s.w.call::<call::PagesList>(&list).unwrap_err().code,
        align52_proto::call::Code::Gone
    );
    s.w.sync();
    assert!(!root.exists());
    fs::rename(moved, &root).unwrap();
    assert!(s.w.ok::<call::PagesList>(&list).preview.is_some());
    s.core.stop();
}
