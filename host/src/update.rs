//! New versions (Tauri's updater, with a key pair of the app's own, not Apple's). The feed is `latest.json` on the
//! newest GitHub Release; the version it names is downloaded and its signature checked against the public key built
//! into this app, and it is installed only when the person says so (Settings › About).
//!
//! When it looks: when About is shown, and at the first capture of a day (the capture key, or the workspace taking the
//! keyboard), while the person lets it (the `update_checks` preference, Settings › About); with that off, only when
//! they ask for one check there. Never at start, so the window waits for nothing, and never on a timer: at rest the
//! app wakes for nothing, and after a look nothing of it is left running. Only a build of the release workflow looks
//! at all (`ALIGN52_UPDATES`); every build made on a person's own machine, and every check's, never does.
//!
//! The public key is in one place: tauri.conf.json, `plugins.updater.pubkey` (the content of the `.pub` file Tauri's
//! signer writes). The release workflow's dry run builds with a key pair made for the run (`ALIGN52_UPDATE_KEY`).
//!
//! What it says goes to every page as the `ui` event `update`, and is the reply to `host.update`; the pages put it
//! in words (About, and one quiet line in the workspace's rail while a new version waits).
use align52_proto::{HostUpdate as State, HostUpdateArgs, RestartOperation, UpdateFailureOperation as Operation};
use serde_json::{json, Value};
use std::fs::File;
use std::io::{self, Read, Seek, Write};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use tauri_plugin_updater::{Error, Update, UpdaterExt};

/// Whether this build updates itself: the release workflow's builds do.
const RELEASED: bool = option_env!("ALIGN52_UPDATES").is_some();
/// A key in place of the one in tauri.conf.json: the dry run's own.
const KEY: Option<&str> = option_env!("ALIGN52_UPDATE_KEY");
/// Whether the updater is on in this run (`configure`).
static ON: AtomicBool = AtomicBool::new(false);
/// Whether the person lets it ask by itself (`update_checks`): not until the core's records have said so.
static ALLOWED: AtomicBool = AtomicBool::new(false);
/// The longest a look or a download may stall before it is given up.
const STALL: Duration = Duration::from_secs(60);

/// Whether install stops in `Installed` and waits for an explicit restart (macOS);
/// on Windows the passive installer closes the app itself, so install and restart stay one step.
const TWO_STEP_INSTALL: bool = cfg!(target_os = "macos");
/// Longest first line of release notes kept as a one-line sidebar headline.
const MAX_HEADLINE_CHARS: usize = 32;

struct Updates<T = Update> {
    state: State,
    found: Option<T>,
}

impl<T> Updates<T> {
    fn begin_look(&mut self) -> bool {
        if matches!(
            self.state,
            State::Installed { .. }
                | State::RestartFailed { .. }
                | State::Restarting { .. }
                | State::Looking
                | State::Downloading { .. }
                | State::Installing { .. }
        ) {
            return false;
        }
        self.found = None;
        self.state = State::Looking;
        true
    }

    fn begin_restart(&mut self) -> Result<String, String> {
        let version = match &self.state {
            State::Installed { version } | State::RestartFailed { version, .. } => version.clone(),
            _ => return Err("Align52 has no installed update waiting for a restart.".into()),
        };
        self.state = State::Restarting { version: version.clone() };
        Ok(version)
    }

    fn begin_install(&mut self) -> Result<Option<T>, String> {
        if matches!(self.state, State::Downloading { .. } | State::Installing { .. }) {
            return Ok(None);
        }
        let version = match &self.state {
            State::Available { version, .. } => version.clone(),
            State::Failed { operation: Operation::Download | Operation::Install, version: Some(version), .. } => {
                version.clone()
            }
            _ => return Err("There is no new version to install".into()),
        };
        let Some(update) = self.found.take() else {
            return Err("There is no new version to install".into());
        };
        self.state = State::Downloading { version, percent: None };
        Ok(Some(update))
    }

    fn fail_install(
        &mut self,
        update: T,
        operation: Operation,
        version: String,
        kind: String,
        why: String,
        details: String,
    ) {
        self.found = Some(update);
        self.state = State::Failed { operation, kind: Some(kind), details, why, version: Some(version) };
    }

    /// Completes an install on disk. Returns `true` when the host should restart immediately (Windows).
    fn finish_install(&mut self, version: String, two_step: bool) -> bool {
        self.found = None;
        if two_step {
            self.state = State::Installed { version };
            false
        } else {
            self.state = State::Restarting { version };
            true
        }
    }
}

static UPDATES: Mutex<Updates> = Mutex::new(Updates { state: State::Unknown, found: None });
static LAST_CAPTURE: Mutex<Option<chrono::NaiveDate>> = Mutex::new(None);

/// Whether the updater is on, its configuration (tauri.conf.json's `plugins.updater`) made final before the app is
/// built: a key in place of the file's when the build was given one, and a check's own feed
/// (`ALIGN52_UPDATE_FEED`, on this machine) in place of the release's.
pub fn configure(config: &mut tauri::Config) -> bool {
    // A review build (`crate::REVIEW`) never updates: it is tried beside the person's own Align52, which does.
    let Some(updater) = config.plugins.0.get_mut("updater").filter(|_| RELEASED && !crate::REVIEW) else {
        return false;
    };
    if let Some(key) = KEY.map(str::trim).filter(|k| !k.is_empty()) {
        updater["pubkey"] = json!(key);
    }
    if updater["pubkey"].as_str().is_none_or(|k| k.trim().is_empty()) {
        return false;
    }
    if let Ok(feed) = std::env::var("ALIGN52_UPDATE_FEED") {
        // Plain http on this machine only; what it names is still checked against the key.
        updater["dangerousInsecureTransportProtocol"] = json!(feed.starts_with("http://127.0.0.1:"));
        updater["endpoints"] = json!([feed]);
    }
    ON.store(true, Ordering::Relaxed);
    true
}

fn set(app: &AppHandle, state: State) {
    let mut u = UPDATES.lock().unwrap();
    u.state = state;
    announce(app, &u.state);
}

fn announce(app: &AppHandle, state: &State) {
    let mut said = serde_json::to_value(state).unwrap_or_default();
    said["do"] = json!("update");
    let _ = app.emit("ui", said);
}

/// The `update_checks` preference, as the core's records have it now.
pub fn allow(on: bool) {
    ALLOWED.store(on, Ordering::Relaxed);
}

/// What sets a look off: About shown (`look`) while the person lets the app ask by itself, or the person's own
/// Check now (`look` and `now`), which asks once whatever the preference says.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Asked {
    About,
    Now,
    Capture,
}

/// Whether to ask GitHub now: only in a build that updates itself, and only by itself while the person lets it.
fn asks(on: bool, allowed: bool, asked: Asked) -> bool {
    on && match asked {
        Asked::Now => true,
        Asked::About | Asked::Capture => allowed,
    }
}

/// The state, for `host.update`; with `look`, a look begins unless one is under way and the person let it (`now`: they
/// asked for this one). With `install`, the version found is downloaded and installed: the person said so.
pub fn call(app: &AppHandle, args: &Value) -> Result<Value, String> {
    let on = ON.load(Ordering::Relaxed);
    if !on {
        return Ok(serde_json::to_value(State::Off).unwrap_or_default());
    }
    let args: HostUpdateArgs =
        serde_json::from_value(args.clone()).map_err(|e| format!("Align52 could not read the update request. {e}"))?;
    let asked = if args.now == Some(true) { Asked::Now } else { Asked::About };
    if args.install == Some(true) {
        install(app)?;
    } else if args.look == Some(true) && asks(on, ALLOWED.load(Ordering::Relaxed), asked) {
        look(app);
    }
    Ok(serde_json::to_value(&UPDATES.lock().unwrap().state).unwrap_or_default())
}

/// Two windows or a restart on the same local date share one automatic capture check.
fn first_capture(last: &mut Option<chrono::NaiveDate>, data: &Path, today: chrono::NaiveDate) -> io::Result<bool> {
    if last.replace(today) == Some(today) {
        return Ok(false);
    }
    let mut record =
        File::options().read(true).write(true).create(true).truncate(false).open(data.join("update-day"))?;
    record.lock()?;
    let mut last = String::new();
    record.read_to_string(&mut last)?;
    let today = today.to_string();
    if last == today {
        return Ok(false);
    }
    record.rewind()?;
    record.write_all(today.as_bytes())?;
    record.set_len(today.len() as u64)?;
    Ok(true)
}

pub fn daily(app: &AppHandle) {
    if !asks(ON.load(Ordering::Relaxed), ALLOWED.load(Ordering::Relaxed), Asked::Capture) {
        return;
    }
    let due =
        first_capture(&mut LAST_CAPTURE.lock().unwrap(), &crate::data_folder(), chrono::Local::now().date_naive());
    match due {
        Ok(true) => look(app),
        Ok(false) => {}
        Err(e) => {
            eprintln!("Cannot remember the day of the update check: {e}");
            look(app);
        }
    }
}

fn look(app: &AppHandle) {
    {
        let mut u = UPDATES.lock().unwrap();
        if !u.begin_look() {
            return;
        }
        announce(app, &u.state);
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let checked = match app.updater_builder().timeout(STALL).build() {
            Ok(updater) => updater.check().await,
            Err(e) => Err(e),
        };
        let current = app.package_info().version.to_string();
        let mut u = UPDATES.lock().unwrap();
        u.state = match checked {
            Ok(Some(update)) => {
                let notes = update.body.clone().unwrap_or_default();
                let headline = headline_from_notes(&notes, &update.version);
                let state = State::Available { version: update.version.clone(), notes, headline };
                u.found = Some(update);
                state
            }
            // No release names a version yet (the newest has no feed): nothing newer.
            Ok(None) | Err(Error::ReleaseNotFound) => State::Current { version: current },
            Err(e) => State::Failed {
                operation: Operation::Check,
                kind: Some(failure_kind(&e).into()),
                details: e.to_string(),
                why: plain(&e),
                version: None,
            },
        };
        announce(&app, &u.state);
    });
}

fn install(app: &AppHandle) -> Result<(), String> {
    let update = {
        let mut u = UPDATES.lock().unwrap();
        let Some(update) = u.begin_install()? else { return Ok(()) };
        announce(app, &u.state);
        update
    };
    let version = update.version.clone();
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let (mut got, mut said) = (0u64, None);
        let progress = app.clone();
        let downloaded = update
            .download(
                |chunk, total| {
                    got += chunk as u64;
                    let percent = total.filter(|t| *t > 0).map(|t| (got * 100 / t).min(100) as u8);
                    if percent != said {
                        said = percent;
                        set(&progress, State::Downloading { version: update.version.clone(), percent });
                    }
                },
                || (),
            )
            .await;
        let fail = |update: Update, operation: Operation, e: Error| {
            let mut u = UPDATES.lock().unwrap();
            u.fail_install(update, operation, version.clone(), failure_kind(&e).into(), plain(&e), e.to_string());
            announce(&app, &u.state);
        };
        let bytes = match downloaded {
            Ok(bytes) => bytes,
            Err(e) => return fail(update, Operation::Download, e),
        };
        set(&app, State::Installing { version: version.clone() });
        if let Err(e) = update.install(bytes) {
            return fail(update, Operation::Install, e);
        }
        let restart_now = {
            let mut u = UPDATES.lock().unwrap();
            let now = u.finish_install(version.clone(), TWO_STEP_INSTALL);
            announce(&app, &u.state);
            now
        };
        if restart_now {
            launch_installed(&app, version);
        }
    });
    Ok(())
}

/// Starts the version just installed in this one's place. Tauri starts it through LaunchServices on a Mac, which gives
/// it none of this run's environment: right for a person, wrong for a check (`ALIGN52_PASSIVE`), whose run would then
/// start on the person's own data folder, in front. A check's run is started again as it was started.
pub(crate) fn restart_installed(app: &AppHandle) -> Result<Value, String> {
    let version = {
        let mut u = UPDATES.lock().unwrap();
        let version = u.begin_restart()?;
        announce(app, &u.state);
        version
    };
    launch_installed(app, version);
    Ok(Value::Null)
}

fn launch_installed(app: &AppHandle, version: String) {
    let result = start_installed();
    match result {
        Ok(()) => {
            crate::core::abandon();
            crate::log(json!({"event":"updated"}));
            app.exit(0);
        }
        Err(e) => set(
            app,
            State::RestartFailed {
                operation: RestartOperation::Restart,
                version,
                kind: Some("Could not start".into()),
                details: e.to_string(),
                why: "The update was installed, but Align52 could not restart.".into(),
            },
        ),
    }
}

fn start_installed() -> io::Result<()> {
    let exe = std::env::current_exe()?;
    #[cfg(target_os = "macos")]
    if std::env::var_os("ALIGN52_PASSIVE").is_none() {
        if let Some(bundle) = exe.ancestors().find(|p| p.extension().is_some_and(|e| e == "app")) {
            let output = std::process::Command::new("/usr/bin/open").args(["-n", "-g"]).arg(bundle).output()?;
            return if output.status.success() {
                Ok(())
            } else {
                Err(io::Error::other(String::from_utf8_lossy(&output.stderr).trim().to_owned()))
            };
        }
    }
    std::process::Command::new(exe).args(std::env::args_os().skip(1)).spawn().map(drop)
}

/// First non-empty line of the release notes when it is short enough to stand as one sidebar headline.
fn headline_from_notes(notes: &str, version: &str) -> Option<String> {
    let first = notes.lines().map(str::trim).find(|line| !line.is_empty())?;
    let cleaned = first.trim_start_matches('#').trim_start();
    if cleaned.is_empty() || cleaned.starts_with("- ") || cleaned.starts_with("* ") {
        return None;
    }
    if cleaned.trim_start_matches('v') == version {
        return None;
    }
    if cleaned.chars().count() > MAX_HEADLINE_CHARS {
        return None;
    }
    Some(cleaned.to_owned())
}

/// Short label for the sidebar's one-line failed row, beside the full sentence from [`plain`].
fn failure_kind(e: &Error) -> &'static str {
    match e {
        Error::Reqwest(_) | Error::Network(_) | Error::Http(_) => "GitHub not reached",
        Error::Minisign(_)
        | Error::Base64(_)
        | Error::SignatureUtf8(_)
        | Error::SignedVersionMismatch { .. }
        | Error::MissingSignedVersion => "Bad signature",
        Error::TargetNotFound(_) | Error::TargetsNotFound(_) | Error::UnsupportedArch | Error::UnsupportedOs => {
            "No installer"
        }
        Error::Io(io) if io.kind() == io::ErrorKind::PermissionDenied => "Not permitted",
        Error::Io(_) => "Could not write",
        Error::AuthenticationFailed => "Not permitted",
        Error::BinaryNotFoundInArchive
        | Error::InvalidUpdaterFormat
        | Error::FailedToDetermineExtractPath
        | Error::TempDirNotFound
        | Error::TempDirNotOnSameMountPoint => "Could not unpack",
        Error::PreviousAppNotRestored(_) => "Could not replace",
        Error::Semver(_)
        | Error::Serialization(_)
        | Error::UrlParse(_)
        | Error::EmptyEndpoints
        | Error::InsecureTransportProtocol
        | Error::FormatDate => "Bad release feed",
        _ => "Failed",
    }
}

/// What went wrong, as a person would say it.
fn plain(e: &Error) -> String {
    match e {
        Error::Reqwest(_) | Error::Network(_) | Error::Http(_) => {
            "Align52 could not reach GitHub, where new versions are published".into()
        }
        Error::Minisign(_)
        | Error::Base64(_)
        | Error::SignatureUtf8(_)
        | Error::SignedVersionMismatch { .. }
        | Error::MissingSignedVersion => {
            "The new version's signature does not match Align52's, so it was not installed".into()
        }
        Error::TargetNotFound(_) | Error::TargetsNotFound(_) => {
            format!("This release has no installer for {}.", std::env::consts::OS)
        }
        other => other.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_failed_restart_can_only_retry_the_installed_version() {
        let mut updates = Updates::<u8> {
            found: None,
            state: State::RestartFailed {
                operation: RestartOperation::Restart,
                version: "2.2".into(),
                kind: Some("Could not start".into()),
                why: "Restart failed.".into(),
                details: "OS reason".into(),
            },
        };
        let wire = serde_json::to_value(&updates.state).unwrap();
        assert_eq!(wire["state"], "restart_failed");
        assert_eq!(wire["operation"], "restart");
        assert_eq!(wire["kind"], "Could not start");
        assert!(!updates.begin_look());
        assert!(updates.begin_install().is_err());
        assert_eq!(updates.begin_restart().unwrap(), "2.2");
        assert!(updates.begin_restart().is_err());
    }

    #[test]
    fn two_step_install_waits_for_restart_while_one_step_restarts_immediately() {
        let mut mac_updates = Updates {
            state: State::Available { version: "4.0.2".into(), notes: String::new(), headline: None },
            found: Some(1u8),
        };
        assert_eq!(mac_updates.begin_install().unwrap(), Some(1));
        assert!(!mac_updates.finish_install("4.0.2".into(), true));
        let wire = serde_json::to_value(&mac_updates.state).unwrap();
        assert_eq!(wire["state"], "installed");
        assert_eq!(wire["version"], "4.0.2");
        assert!(!mac_updates.begin_look());
        assert!(mac_updates.begin_install().is_err());
        assert_eq!(mac_updates.begin_restart().unwrap(), "4.0.2");
        assert_eq!(mac_updates.state, State::Restarting { version: "4.0.2".into() });
        assert!(mac_updates.begin_restart().is_err());

        let mut win_updates = Updates {
            state: State::Available { version: "4.0.2".into(), notes: String::new(), headline: None },
            found: Some(2u8),
        };
        assert_eq!(win_updates.begin_install().unwrap(), Some(2));
        assert!(win_updates.finish_install("4.0.2".into(), false));
        assert_eq!(win_updates.state, State::Restarting { version: "4.0.2".into() });
    }

    #[test]
    fn failed_download_or_install_keeps_offer_so_install_can_be_retried() {
        let mut updates = Updates {
            state: State::Available { version: "4.0.2".into(), notes: String::new(), headline: None },
            found: Some(9u8),
        };
        let offer = updates.begin_install().unwrap().unwrap();
        updates.fail_install(
            offer,
            Operation::Download,
            "4.0.2".into(),
            "GitHub not reached".into(),
            "Align52 could not reach GitHub, where new versions are published".into(),
            "timeout".into(),
        );
        let wire = serde_json::to_value(&updates.state).unwrap();
        assert_eq!(wire["state"], "failed");
        assert_eq!(wire["operation"], "download");
        assert_eq!(wire["kind"], "GitHub not reached");
        assert_eq!(wire["version"], "4.0.2");
        let retry = updates.begin_install().unwrap().unwrap();
        assert_eq!(retry, 9);
        updates.fail_install(
            retry,
            Operation::Install,
            "4.0.2".into(),
            "Not permitted".into(),
            "permission denied".into(),
            "EACCES".into(),
        );
        assert_eq!(updates.begin_install().unwrap(), Some(9));
    }

    #[test]
    fn failure_kind_names_short_causes_for_updater_errors() {
        assert_eq!(failure_kind(&Error::Network("dns".into())), "GitHub not reached");
        assert_eq!(failure_kind(&Error::SignatureUtf8("bad".into())), "Bad signature");
        assert_eq!(
            failure_kind(&Error::SignedVersionMismatch { signed: "4.0.1".into(), announced: "4.0.2".into() }),
            "Bad signature"
        );
        assert_eq!(failure_kind(&Error::MissingSignedVersion), "Bad signature");
        assert_eq!(failure_kind(&Error::TargetNotFound("darwin-aarch64".into())), "No installer");
        assert_eq!(failure_kind(&Error::Io(io::Error::new(io::ErrorKind::PermissionDenied, "ro"))), "Not permitted");
        assert_eq!(failure_kind(&Error::Io(io::Error::other("disk full"))), "Could not write");
        assert_eq!(failure_kind(&Error::AuthenticationFailed), "Not permitted");
        assert_eq!(failure_kind(&Error::BinaryNotFoundInArchive), "Could not unpack");
        assert_eq!(failure_kind(&Error::PreviousAppNotRestored("/tmp/old".into())), "Could not replace");
        assert_eq!(failure_kind(&Error::EmptyEndpoints), "Bad release feed");
        assert_eq!(failure_kind(&Error::InsecureTransportProtocol), "Bad release feed");
    }

    #[test]
    fn headline_from_notes_keeps_short_first_line_and_omits_long_ones() {
        assert_eq!(
            headline_from_notes("Statistics for every agent", "4.0.2").as_deref(),
            Some("Statistics for every agent")
        );
        assert_eq!(
            headline_from_notes("\n\n# Page tabs beside the board\n\nLonger release description.", "4.0.2").as_deref(),
            Some("Page tabs beside the board")
        );
        assert_eq!(headline_from_notes("", "4.0.2"), None);
        assert_eq!(headline_from_notes("   \n  ", "4.0.2"), None);
        assert_eq!(headline_from_notes("- Fixed a bug", "4.0.2"), None);
        assert_eq!(headline_from_notes("v4.0.2\nMore details", "4.0.2"), None);
        assert_eq!(headline_from_notes("4.0.2", "4.0.2"), None);
        // One sidebar line: 32 characters fit beside the notice's indent, 33 do not.
        assert_eq!(headline_from_notes(&"é".repeat(32), "4.0.2").map(|h| h.chars().count()), Some(32));
        assert_eq!(headline_from_notes(&"é".repeat(33), "4.0.2"), None);
        assert_eq!(
            headline_from_notes("Align52 4.0.1 opens a page from the board as a tab beside the Project tab.", "4.0.1"),
            None
        );
    }

    #[test]
    fn two_windows_cannot_install_twice_or_install_an_offer_under_review() {
        let offer = || Updates {
            state: State::Available { version: "2.0.1".into(), notes: String::new(), headline: None },
            found: Some(7),
        };
        let mut u = offer();
        assert!(u.begin_look());
        assert!(!u.begin_look());
        assert!(u.begin_install().is_err());
        u.state = State::Current { version: "2.0.0".into() };
        assert!(u.begin_install().is_err());
        let mut u = offer();
        assert_eq!(u.begin_install().unwrap(), Some(7));
        assert_eq!(u.begin_install().unwrap(), None);
        assert!(!u.begin_look());
    }

    #[test]
    fn captures_share_one_check_per_local_date_across_restarts() {
        let dir = align52_test_folder::root().join(format!("tt-update-day-{}", align52_proto::DeviceId::mint().uuid()));
        std::fs::create_dir(&dir).unwrap();
        let today = chrono::NaiveDate::from_ymd_opt(2026, 11, 28).unwrap();
        std::thread::scope(|scope| {
            let other = scope.spawn(|| first_capture(&mut None, &dir, today).unwrap());
            assert_ne!(first_capture(&mut None, &dir, today).unwrap(), other.join().unwrap());
        });
        let mut restarted = None;
        assert!(!first_capture(&mut restarted, &dir, today).unwrap());
        assert!(first_capture(&mut restarted, &dir, today.succ_opt().unwrap()).unwrap());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn with_the_switch_off_nothing_asks_github_but_the_persons_own_check() {
        // On, as it is by default: About asks, and the first capture of a day.
        assert!(asks(true, true, Asked::About));
        assert!(asks(true, true, Asked::Capture));
        // Off: neither About nor a capture, whenever it is due; Check now asks, once each time.
        assert!(!asks(true, false, Asked::About));
        assert!(!asks(true, false, Asked::Capture));
        assert!(asks(true, false, Asked::Now));
        // A build made on this computer never asks, whatever the switch and whoever asks.
        for allowed in [true, false] {
            for asked in [Asked::About, Asked::Now, Asked::Capture] {
                assert!(!asks(false, allowed, asked), "{asked:?}");
            }
        }
        // Until the core's records have said, the app asks nothing by itself.
        assert!(!ALLOWED.load(Ordering::Relaxed));
    }
}
