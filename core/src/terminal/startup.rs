//! Only the visible startup screen matters. Scrollback and previously erased
//! menu choices cannot authorize a paste.
use crate::agents::Agent;
use crate::state::Report;
use align52_proto::{SessionId, Size};

pub(super) struct Startup {
    pub session: SessionId,
    pub screen: vt100::Parser,
    agent: &'static dyn Agent,
    argument: bool,
    pub hook_can_release: bool,
    pub ready: Option<Report>,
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
            dialog: None,
        }
    }

    pub fn draw(&mut self, bytes: &[u8]) {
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
        watch.draw(screen.as_bytes());
        assert!(watch.hook_can_release);
        watch.draw("\r\nYes, I trust this folder".as_bytes());
        assert!(!watch.hook_can_release);
    }
}
