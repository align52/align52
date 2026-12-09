//! Window focus and keyboard routing for “Terminals first”.
use serde_json::{json, Value};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter};

/// What the workspace window shows, as its page says it.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub enum Shows {
    /// There is no window.
    #[default]
    Closed,
    /// A workspace's panes: the sessions whose terminals are shown, each with its strip.
    Terminals(Vec<String>),
    /// Anything else: Settings, another sheet, Earlier.
    Elsewhere,
}

/// The question the answer keys act on (`glance`), as far as the rule needs it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Asks {
    pub id: String,
    /// The session whose terminal it is asked in; none for the router's question.
    pub session: Option<String>,
    /// Only its terminal can answer it: a trust or sign-in prompt, or a question the agent asked there.
    pub terminal: bool,
    /// A yes-or-no question, which Yes answers.
    pub confirm: bool,
    pub prompt: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Situation {
    /// Align52's window is in front.
    pub front: bool,
    pub shows: Shows,
    pub question: Option<Asks>,
}

/// Where a waiting question is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Place {
    /// In the strip under its terminal.
    Strip,
    /// A quiet line at the window's top that leads to it.
    Line,
    /// In the status menu.
    Icon,
}

impl Place {
    pub fn word(self) -> &'static str {
        match self {
            Place::Strip => "strip",
            Place::Line => "line",
            Place::Icon => "icon",
        }
    }
}

/// The keys that work from any app.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Key {
    Capture,
    /// ⌃⌥J: the waiting question.
    Answer,
    /// ⌃⌥Y.
    Yes,
    /// ⌃⌥N.
    No,
}

/// What a key does.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Goes {
    /// The New session menu opens over what the window shows.
    NewTask,
    /// The window comes forward at the question: its terminal, or Home for the router's.
    Question(String),
    /// The core answers as the person said: `answer.affirm` or `answer.deny`.
    Core(&'static str),
    Nothing,
}

impl Situation {
    /// Where the waiting question is (rules 1, 2, 3 and 6). None while nothing waits.
    pub fn question(&self) -> Option<Place> {
        let q = self.question.as_ref()?;
        Some(match &self.shows {
            _ if !self.front => Place::Icon,
            Shows::Terminals(shown) if q.session.as_ref().is_some_and(|s| shown.contains(s)) => Place::Strip,
            _ => Place::Line,
        })
    }

    /// What a key from any app does (rules 1, 2 and 5).
    pub fn key(&self, key: Key) -> Goes {
        let ask = || match &self.question {
            None => Goes::Nothing,
            Some(q) => Goes::Question(q.id.clone()),
        };
        match key {
            Key::Capture => Goes::NewTask,
            Key::Answer => ask(),
            Key::Yes => match &self.question {
                Some(q) if !q.terminal && q.confirm => Goes::Core("answer.affirm"),
                // Yes does not answer a question with choices or words: the keys bring the person to it instead.
                _ => ask(),
            },
            Key::No => match &self.question {
                Some(q) if !q.terminal => Goes::Core("answer.deny"),
                _ => ask(),
            },
        }
    }
}

#[derive(Default)]
struct State {
    /// The app is the active one, as the system said last (the Mac's activate and resign notices).
    active: bool,
    /// One of the workspace windows has the keyboard, as it said last.
    key: bool,
    /// The workspace window that has the keyboard, or had it last: the one the rule, the keys and the menu speak of.
    last: String,
    /// The windows of which none is on screen, as the Mac says it (native.rs `watch_seen`); Windows asks it with the
    /// current foreground process.
    unseen: Vec<String>,
    /// A check's run says where the window is instead of the system, which never puts a passive run in front.
    told: Option<bool>,
    /// While the window's own dialog is open (the folder chooser) the window stays as it was.
    workspace_panels: usize,
    panels: usize,
    front: bool,
    /// What each workspace window shows, by its label.
    shows: Vec<(String, Shows)>,
    question: Option<Asks>,
    /// What the pages were told last.
    sent: Value,
}

static STATE: Mutex<State> = Mutex::new(State {
    active: false,
    key: false,
    last: String::new(),
    unseen: Vec::new(),
    told: None,
    workspace_panels: 0,
    panels: 0,
    front: false,
    shows: Vec::new(),
    question: None,
    sent: Value::Null,
});

fn with<T>(f: impl FnOnce(&mut State) -> T) -> T {
    f(&mut STATE.lock().unwrap())
}

/// Whether the window that has the keyboard can be seen.
fn seen_now(st: &State) -> bool {
    !st.unseen.contains(&st.last)
}

/// The window that has the keyboard, or had it last.
pub fn last() -> String {
    with(|st| st.last.clone())
}

/// What the window that has the keyboard shows.
fn shows_of(st: &State) -> Shows {
    st.shows.iter().find(|(label, _)| *label == st.last).map_or(Shows::Closed, |(_, s)| s.clone())
}

pub fn situation() -> Situation {
    with(|st| Situation { front: st.front, shows: shows_of(st), question: st.question.clone() })
}

/// Whether the window is in front now.
pub fn front() -> bool {
    with(|st| st.front)
}

/// The native folder panel keeps presence in front while it owns keyboard editing.
pub fn can_edit_workspace() -> bool {
    with(|st| st.can_edit())
}

/// WebView2 can keep focus on its child window when another process becomes active.
/// Read the foreground process for each tray update, including each microphone sample.
#[cfg(windows)]
pub fn status_front() -> bool {
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};
    with(|st| st.told).unwrap_or_else(|| {
        let mut pid = 0;
        unsafe { GetWindowThreadProcessId(GetForegroundWindow(), &mut pid) };
        pid == std::process::id()
    })
}

#[cfg(not(windows))]
pub use front as status_front;

/// What the workspace is told: where Align52 is, the window it is in (`window`), and where the waiting question is.
fn verdict(s: &Situation) -> Value {
    json!({"do": "where", "front": s.front, "window": last(),
        "place": s.question().map(Place::word), "question": s.question.as_ref().map(|q| q.id.clone())})
}

/// Send the window its new focus and prompt state.
fn changed(app: &AppHandle) {
    let s = situation();
    let now = verdict(&s);
    let before = with(|st| std::mem::replace(&mut st.sent, now.clone()));
    if before == now {
        return;
    }
    crate::log(json!({"event": "where", "front": s.front,
        "place": now["place"], "shows": format!("{:?}", s.shows)}));
    let _ = app.emit("ui", now);
    crate::keys::sync_talk(app, s.front);
    crate::tray::redraw(app);
}

/// The system's account of the windows changed: the app became active or stopped being it (`active`), or a workspace
/// window took the keyboard or none has it (`window`: its label, or none). Windows tells both at once, from the window
/// in front.
pub fn told(app: &AppHandle, active: Option<bool>, window: Option<Option<&str>>) {
    let moved = with(|st| {
        st.active = active.unwrap_or(st.active);
        if let Some(window) = window {
            st.key = window.is_some();
            if let Some(label) = window {
                st.last = label.to_owned();
            }
        }
        let front = st.told.unwrap_or(st.active && st.key && seen_now(st));
        if st.workspace_panels == 0 {
            st.front = front;
        }
        st.workspace_panels == 0
    });
    if moved {
        changed(app);
    }
}

/// Whether any of a window can be seen (the Mac): a window on another Space, minimised or hidden is not in front,
/// whatever has the keyboard.
#[cfg(target_os = "macos")]
pub fn seen(app: &AppHandle, label: &str, seen: bool) {
    let was = with(|st| {
        let was = seen_now(st);
        st.unseen.retain(|l| l != label);
        if !seen {
            st.unseen.push(label.to_owned());
        }
        was != seen_now(st)
    });
    if was {
        told(app, None, None);
    }
}

/// A workspace window is gone: it shows nothing, and if it had the keyboard, nothing of Align52 is in front until
/// another window says it has it.
pub fn closed(app: &AppHandle, label: &str) {
    with(|st| {
        st.shows.retain(|(l, _)| l != label);
        st.unseen.retain(|l| l != label);
        if st.last == label {
            st.key = false;
            if st.told.is_none() {
                st.front = false;
            }
        }
    });
    changed(app);
}

/// A check says where the window is (`where front|behind`), or gives it back to the system (`where system`).
pub fn tell(app: &AppHandle, front: Option<bool>) {
    with(|st| tell_in(st, front));
    changed(app);
}

/// `tell` on the state. The rule speaks of the window that has the keyboard, which the system never gives in a check's
/// run: where none has had it, the window the check says is in front is the main one, so that what the rule says of a
/// question follows what that window shows (the strip under its terminal or the title bar) as it does for a person.
fn tell_in(st: &mut State, front: Option<bool>) {
    st.told = front;
    if front == Some(true) && st.last.is_empty() {
        st.last = crate::workspace::LABEL.to_owned();
    }
    st.front = front.unwrap_or(st.active && st.key && seen_now(st));
}

impl State {
    fn can_edit(&self) -> bool {
        self.front && self.panels == 0
    }

    fn panel_opened(&mut self, workspace: bool) {
        self.panels += 1;
        self.workspace_panels += usize::from(workspace);
    }

    fn panel_closed(&mut self, workspace: bool) {
        self.panels -= 1;
        self.workspace_panels -= usize::from(workspace);
    }
}

/// A native chooser owns Edit until it returns, including one opened by a detached window.
pub fn with_folder_panel<T>(workspace: bool, choose: impl FnOnce() -> T) -> T {
    struct Panel(bool);
    impl Drop for Panel {
        fn drop(&mut self) {
            with(|st| st.panel_closed(self.0));
        }
    }
    with(|st| st.panel_opened(workspace));
    let _panel = Panel(workspace);
    choose()
}

/// What a workspace window shows, from its page.
pub fn shows(app: &AppHandle, label: &str, shows: Shows) {
    let before = with(|st| match st.shows.iter_mut().find(|(l, _)| l == label) {
        Some((_, was)) => Some(std::mem::replace(was, shows.clone())),
        None => {
            st.shows.push((label.to_owned(), shows.clone()));
            None
        }
    });
    if before.as_ref() != Some(&shows) {
        changed(app);
    }
}

/// The waiting question changed (`glance`, or the question's own row).
pub fn question(app: &AppHandle, question: Option<Asks>) {
    if with(|st| std::mem::replace(&mut st.question, question.clone())) != question {
        changed(app);
    }
}

/// `host.where {shows?, terminals?}` from the page of the window `label`: with `shows`, what that window shows now
/// ("terminals" with the sessions shown, or "elsewhere"). The reply is what the pages are told.
pub fn call(app: &AppHandle, label: &str, args: &Value) -> Value {
    if let Some(word) = args.get("shows").and_then(Value::as_str) {
        let terminals = || {
            let all = args.get("terminals").and_then(Value::as_array);
            all.into_iter().flatten().filter_map(Value::as_str).map(str::to_owned).collect()
        };
        shows(
            app,
            label,
            match word {
                "terminals" => Shows::Terminals(terminals()),
                _ => Shows::Elsewhere,
            },
        );
    }
    verdict(&situation())
}

/// What a check may know.
pub fn state() -> Value {
    let s = situation();
    let (active, key, seen, told) = with(|st| (st.active, st.key, seen_now(st), st.told));
    json!({"front": s.front, "window": last(), "active": active, "key": key, "seen": seen, "told": told,
        "shows": format!("{:?}", s.shows), "place": s.question().map(Place::word),
        "question": s.question.as_ref().map(|q| q.id.clone())})
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn folder_panels_take_edit_until_the_last_one_closes() {
        let mut st = State { front: true, ..Default::default() };
        assert!(st.can_edit());
        st.panel_opened(true);
        st.panel_opened(false);
        assert!(!st.can_edit());
        st.panel_closed(true);
        assert!(!st.can_edit());
        st.panel_closed(false);
        assert!(st.can_edit());
        st.front = false;
        assert!(!st.can_edit());
    }

    #[test]
    fn a_prompt_uses_its_terminal_the_title_line_or_the_status_menu() {
        let mut state = Situation {
            front: false,
            shows: Shows::Elsewhere,
            question: Some(Asks {
                id: "q".into(),
                session: Some("s".into()),
                confirm: true,
                terminal: false,
                prompt: "A question?".into(),
            }),
        };
        assert_eq!(state.question(), Some(Place::Icon));
        assert_eq!(state.key(Key::Capture), Goes::NewTask);
        assert_eq!(state.key(Key::Answer), Goes::Question("q".into()));
        assert_eq!(state.key(Key::Yes), Goes::Core("answer.affirm"));
        state.front = true;
        assert_eq!(state.question(), Some(Place::Line));
        state.shows = Shows::Terminals(vec!["s".into()]);
        assert_eq!(state.question(), Some(Place::Strip));
        state.question = None;
        assert_eq!(state.question(), None);
    }
}
