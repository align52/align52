//! Only the visible startup screen matters. Scrollback and previously erased
//! menu choices cannot authorize a paste.
use super::process::Frame;
use crate::agents::Agent;
use crate::state::Report;
use align52_proto::{SessionId, Size};
use std::time::{Duration, Instant};

/// How the core knows that nothing its agent has written already covers the
/// prompt on the screen.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Sure {
    /// All the agent has written is drawn.
    Whole,
    /// The agent never stops drawing, and its prompt has stood through all of
    /// it ([`Standing::steady`]).
    Steady,
}

/// Where a terminal cannot be asked for output that is still on its way, a
/// screen shows all of it once it has rested for this long.
const QUIET: Duration = Duration::from_millis(100);
/// How long a prompt has to stand while its agent goes on drawing.
const STEADY: Duration = Duration::from_millis(300);
/// A synchronized frame without an end counts as ended after this long, as
/// it does in other terminals.
const FRAME_LOST: Duration = Duration::from_secs(1);

/// How a prompt has stood on the screens drawn since its agent said it is
/// ready. Output comes in the order it was written: a question that was on
/// its way by then shows itself while the drawing goes on.
struct Standing {
    stands: bool,
    /// How long it has, through how much drawing.
    stood: Duration,
    /// When the reader began to wait for what was drawn last, or the report
    /// if that came later.
    from: Instant,
    /// When a screen was drawn last, or the report came.
    at: Instant,
}

impl Standing {
    fn new(now: Instant) -> Self {
        Self {
            stands: false,
            stood: Duration::ZERO,
            from: now,
            at: now,
        }
    }

    fn reported(&mut self, now: Instant) {
        self.stood = Duration::ZERO;
        (self.from, self.at) = (self.from.max(now), self.at.max(now));
    }

    /// A screen was drawn at `now` from what the reader waited for since `from`.
    fn drew(&mut self, from: Instant, now: Instant, stands: bool) {
        // A pause counts as rest at most: a reader that did not get to run
        // for a while has taken nothing meanwhile.
        let since = from.saturating_duration_since(self.from).min(QUIET);
        self.stood = match self.stands && stands {
            true => self.stood + since,
            false => Duration::ZERO,
        };
        self.stands = stands;
        (self.from, self.at) = (self.from.max(from), self.at.max(now));
    }

    /// Nothing was drawn for a while, neither before nor after the report.
    fn quiet(&self, now: Instant) -> bool {
        now.saturating_duration_since(self.at) >= QUIET
    }

    /// The prompt stood on every screen for a while since the report.
    fn steady(&self) -> bool {
        self.stands && self.stood >= STEADY
    }
}

pub(super) struct Startup {
    pub session: SessionId,
    pub screen: vt100::Parser,
    agent: &'static dyn Agent,
    argument: bool,
    pub hook_can_release: bool,
    /// The agent's report that it is ready, held back until its prompt stands
    /// on a screen that shows all it has written.
    pub ready: Option<Report>,
    standing: Standing,
    frame: Frame,
    /// The report once it was let through, while a prompt still waits to be
    /// typed: the screen is watched until that is written.
    pub released: Option<Report>,
    /// How many dialogs came up since.
    pub asked: u32,
    /// The last of them has not been closed yet.
    pub asks: bool,
    /// The screen is to be judged again shortly.
    pub looking: bool,
    pub dialog: Option<&'static str>,
}

impl Startup {
    pub fn new(session: SessionId, agent: &'static dyn Agent, size: Size, argument: bool) -> Self {
        Self {
            session,
            screen: vt100::Parser::new(size.1, size.0, 0),
            agent,
            argument,
            hook_can_release: !argument
                && !matches!(agent.id(), "opencode" | "codex" | "claude" | "pi" | "agy"),
            ready: None,
            standing: Standing::new(Instant::now()),
            frame: Frame::default(),
            released: None,
            asked: 0,
            asks: false,
            looking: false,
            dialog: None,
        }
    }

    /// The agent said that it is ready.
    pub fn reported(&mut self) {
        // Said again while its prompt is waited for, it changes nothing.
        if self.ready.is_none() && self.released.is_none() {
            self.standing.reported(Instant::now());
        }
    }

    /// Whether the agent's prompt stands on the screen drawn last. Within a
    /// frame that has only begun that cannot be told.
    pub fn stands(&self) -> bool {
        self.hook_can_release && (!self.frame.open || self.standing.at.elapsed() > FRAME_LOST)
    }

    /// How sure it is that nothing the agent has written already covers its
    /// prompt, if at all. `process`: its terminal.
    pub fn sure(&self, process: &super::Process) -> Option<Sure> {
        if !self.stands() {
            return None;
        }
        let rests = process.asks() || self.standing.quiet(Instant::now());
        if rests && process.drawn_all() {
            return Some(Sure::Whole);
        }
        self.standing.steady().then_some(Sure::Steady)
    }

    /// Draws what the agent wrote, for which the reader waited since `from`.
    pub fn draw(&mut self, bytes: &[u8], from: Instant) {
        self.read(bytes);
        self.frame.scan(bytes);
        let now = Instant::now();
        match self.frame.open {
            true => self.standing.at = now,
            false => self.standing.drew(from, now, self.hook_can_release),
        }
    }

    fn read(&mut self, bytes: &[u8]) {
        self.screen.process(bytes);
        let screen = self.screen.screen();
        let lines: Vec<_> = screen.rows(0, screen.size().1).collect();
        let words = lines
            .join(" ")
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .to_lowercase();
        self.dialog = self
            .agent
            .prompts()
            .iter()
            .find(|p| words.contains(&p.shows.to_lowercase()))
            .map(|p| p.asks);
        // The agent will start its own turn after its dialogs. No composer
        // or early ready event authorizes a follow-up before then.
        if self.argument {
            return;
        }
        let (row, _) = screen.cursor_position();
        let row = usize::from(row);
        let menu = lines.iter().any(|s| {
            let s = s
                .trim_start_matches([' ', '›', '>', '❯'])
                .to_ascii_lowercase();
            s.starts_with("1.")
                || [
                    "enter to confirm",
                    "enter confirm",
                    "enter select",
                    "esc to cancel",
                ]
                .iter()
                .any(|m| s.contains(m))
        });
        self.hook_can_release = self.dialog.is_none()
            && !menu
            && match self.agent.id() {
                "agy" => {
                    lines.iter().any(|line| line.trim() == ">") && words.contains("? for shortcuts")
                }
                "opencode" => words.contains("ask anything") && words.contains("ctrl+p commands"),
                "claude" => lines
                    .iter()
                    .filter_map(|s| s.trim().strip_prefix('❯'))
                    .any(|rest| rest.is_empty() || rest.trim_start().starts_with("Try ")),
                "codex" => {
                    !screen.hide_cursor()
                        && lines
                            .get(row)
                            .is_some_and(|s| s.trim_start().starts_with('›'))
                        && words.contains("? for shortcuts")
                }
                _ => !words.is_empty(),
            };
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn claudes_nonbreaking_space_placeholder_accepts_its_ready_event() {
        let claude = crate::agents::find("claude").unwrap();
        let mut watch = Startup::new(SessionId::mint(), claude, Size(110, 30), false);
        let screen = "❯\u{00a0}Try \"edit <filepath> to…\"";
        watch.draw(screen.as_bytes(), Instant::now());
        assert!(watch.hook_can_release && watch.stands());
        watch.draw(b"\x1b[?2026hhalf a frame", Instant::now());
        assert!(!watch.stands(), "the rest of it may be a question");
        watch.draw(b"\x1b[?2026l", Instant::now());
        assert!(watch.stands());
        watch.draw("\r\nYes, I trust this folder".as_bytes(), Instant::now());
        assert!(!watch.hook_can_release && !watch.stands());
    }

    /// An agent's screens drawn every `period` from the report on: when its
    /// prompt first counts, judged as each is drawn and every 25 ms.
    fn counts_after(period: u64, stands: impl Fn(u64) -> bool) -> Option<u64> {
        let start = Instant::now();
        let at = |ms| start + Duration::from_millis(ms);
        let mut standing = Standing::new(start);
        standing.drew(start, start, stands(0));
        standing.reported(start);
        (1..5000).find(|&ms| {
            if ms % period == 0 {
                standing.drew(at(ms - period), at(ms), stands(ms));
            }
            let judged = ms % period == 0 || ms % 25 == 0;
            judged && standing.stands && (standing.quiet(at(ms)) || standing.steady())
        })
    }

    #[test]
    fn a_prompt_counts_after_a_bounded_time_however_often_its_agent_draws() {
        for period in 1..=400 {
            let after = counts_after(period, |_| true).expect("it never counts");
            assert!((100..=510).contains(&after), "every {period} ms: {after}");
            if period < 100 {
                assert!(after >= 300, "every {period} ms: {after}");
            }
        }
    }

    #[test]
    fn a_question_on_its_way_is_not_missed_while_the_agent_goes_on_drawing() {
        for period in 1..=99 {
            // It shows itself late, and stays.
            assert_eq!(counts_after(period, |ms| ms < 290), None, "{period}");
            // It is answered: the prompt starts to count from there on.
            let after = counts_after(period, |ms| !(200..600).contains(&ms));
            assert!(after.unwrap() >= 900, "every {period} ms: {after:?}");
        }
    }

    #[test]
    fn a_reader_that_did_not_run_proves_nothing() {
        let start = Instant::now();
        let at = |ms| start + Duration::from_millis(ms);
        let mut standing = Standing::new(start);
        standing.drew(start, start, true);
        standing.reported(at(10));
        // Taken before the report, drawn after it.
        standing.drew(at(5), at(400), true);
        assert!(!standing.steady() && !standing.quiet(at(450)));
        // It ran again late, and takes all that waited at once.
        for n in 0..50 {
            standing.drew(at(900 + n), at(901 + n), true);
        }
        assert!(!standing.steady(), "stood for {:?}", standing.stood);
        for n in 1..=20 {
            standing.drew(at(950 + n * 10), at(951 + n * 10), true);
        }
        assert!(standing.steady());
    }
}
