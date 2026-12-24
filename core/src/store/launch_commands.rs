//! A laptop's command belongs to the task or terminal it started. Remote
//! machines can serve several laptops without replacing their preferences.
use super::{Connection, OptionalExtension, Result, Store, Tx, commands};
pub use align52_proto::remote::LaunchCommand;
use align52_proto::{SessionId, Uuid};
use rusqlite::{OpenFlags, params};
use std::path::Path;

impl Store {
    pub fn prepare_target_start(
        data: &Path,
        call: &mut align52_proto::Request,
        sandbox: bool,
        sandbox_agent: Option<&str>,
    ) -> std::result::Result<bool, String> {
        if matches!(call.name.as_str(), "remote.capture" | "remote.terminal") {
            return Err("The host prepares the start command for this environment.".into());
        }
        if call.name == "put" && call.args["c"] == "prefs" && call.args["id"] == "agent_commands" {
            return Err("Save the start command on this computer.".into());
        }
        if !sandbox {
            return Ok(false);
        }
        let (name, field, selected) = match call.name.as_str() {
            "thought.capture" if call.args["session_id"].is_null() => {
                ("remote.capture", "capture", call.args["agent"].as_str())
            }
            "terminal.open" if call.args["start"].is_object() => (
                "remote.terminal",
                "terminal",
                call.args["start"]["agent"].as_str(),
            ),
            _ => return Ok(false),
        };
        let selected = selected.or(sandbox_agent.filter(|_| sandbox));
        let commands = Self::launch_commands(data, selected, sandbox)
            .map_err(|_| "This computer’s saved start command could not be read.".to_owned())?;
        if commands.is_empty() {
            return Ok(false);
        }
        call.name = name.into();
        call.args = serde_json::json!({ (field):call.args, "commands":commands });
        Ok(true)
    }

    /// An ordinary target never opens the file containing the assignment prefix.
    /// A disposable sandbox receives only the explicitly selected agent's prefix.
    fn launch_commands(
        data: &Path,
        agent: Option<&str>,
        sandbox: bool,
    ) -> Result<Vec<LaunchCommand>> {
        let conn =
            Connection::open_with_flags(data.join("core.db"), OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        let tx = conn.unchecked_transaction()?;
        // A still-running pre-S1 laptop core has no saved start commands.
        if !tx.table_exists(None, "start_commands")? {
            return Ok(vec![]);
        }
        let mut stmt = tx.prepare(
            "SELECT agent, program, private FROM start_commands WHERE ?1 IS NULL OR agent=?1",
        )?;
        stmt.query_map([agent], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, Option<String>>(2)?,
            ))
        })?
        .map(|row| {
            let (id, program, private) = row?;
            let include = sandbox && agent.is_some();
            let omitted = !sandbox && private.is_some();
            let command = if include {
                commands::join(&tx, program, private)?
            } else {
                program
            };
            Ok(LaunchCommand {
                agent: id,
                command,
                omitted,
            })
        })
        .collect()
    }

    pub(crate) fn adopted_command(
        data: &Path,
        session: SessionId,
        agent: &str,
    ) -> Result<Option<LaunchCommand>> {
        let conn =
            Connection::open_with_flags(data.join("core.db"), OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        let row: Option<String> = conn
            .query_row(
                "SELECT terminal_id FROM sessions WHERE id=?1",
                [session.uuid().to_string()],
                |r| r.get(0),
            )
            .optional()?
            .flatten();
        if let Some(terminal) = row
            && let Some(command) = scoped(&conn, "terminal", &terminal, agent)?
        {
            return Ok(Some(command));
        }
        Ok(commands::read(&conn, agent)?.map(|command| LaunchCommand {
            agent: agent.into(),
            command,
            omitted: false,
        }))
    }

    /// Reads the board level and checkout root for an adopted session so the
    /// shim can attach per-run board delivery without any standing project file.
    pub(crate) fn adopted_board(
        data: &Path,
        session: SessionId,
        cwd: &Path,
    ) -> Result<Option<(align52_proto::BoardLevel, std::path::PathBuf)>> {
        use align52_proto::BoardLevel;
        let conn =
            Connection::open_with_flags(data.join("core.db"), OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        let row: Option<(String, String, Option<bool>, Option<bool>)> = conn
            .query_row(
                "SELECT p.data ->> 'kind', p.folder, o.agents_md, o.board_remind \
                 FROM sessions s \
                 JOIN projects p ON p.id = s.project_id \
                 LEFT JOIN place_policy b ON b.folder=p.id \
                 LEFT JOIN plan_options o ON o.project = coalesce(b.policy,p.id) \
                 WHERE s.id = ?1",
                [session.uuid().to_string()],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .optional()?;
        let Some((kind, folder, agents_md, remind)) = row else {
            return Ok(None);
        };
        if kind != "folder" {
            return Ok(None);
        }
        let root = Path::new(&folder);
        let Some(checkout) = crate::plan::pages::turns::checkout(root, cwd) else {
            return Ok(None);
        };
        let level = match (agents_md.unwrap_or(true), remind.unwrap_or(false)) {
            (false, _) => BoardLevel::Off,
            (true, false) => BoardLevel::Mention,
            (true, true) => BoardLevel::Remind,
        };
        Ok(Some((level, checkout.to_owned())))
    }
}

fn scoped(db: &Connection, kind: &str, id: &str, agent: &str) -> Result<Option<LaunchCommand>> {
    let row = db.query_row("SELECT program, private, omitted FROM launch_commands WHERE kind=?1 AND subject=?2 AND agent=?3",
        params![kind,id,agent], |r| Ok((r.get::<_,String>(0)?, r.get(1)?,r.get(2)?))).optional()?;
    row.map(|(program, private, omitted)| {
        Ok(LaunchCommand {
            agent: agent.into(),
            command: commands::join(db, program, private)?,
            omitted,
        })
    })
    .transpose()
}

fn scoped_program(db: &Connection, kind: &str, id: &str, agent: &str) -> Result<Option<String>> {
    db.query_row(
        "SELECT program FROM launch_commands WHERE kind=?1 AND subject=?2 AND agent=?3",
        params![kind, id, agent],
        |r| r.get(0),
    )
    .optional()
    .map_err(Into::into)
}

impl Tx<'_> {
    pub(crate) fn copy_launch_command(
        &self,
        kind: &str,
        from: Uuid,
        to: Uuid,
        agent: &str,
    ) -> Result<()> {
        self.db.execute("INSERT OR IGNORE INTO launch_commands SELECT 'terminal',?1,agent,program,private,omitted FROM launch_commands WHERE kind=?2 AND subject=?3 AND agent=?4",
            params![to.to_string(),kind,from.to_string(),agent])?;
        Ok(())
    }

    pub(crate) fn save_launch_commands(
        &self,
        kind: &str,
        subject: Uuid,
        list: &[LaunchCommand],
    ) -> Result<()> {
        for entry in list {
            let (program, private) = commands::separate(&self.db, &entry.command)?;
            self.db.execute(
                "INSERT INTO launch_commands VALUES (?1,?2,?3,?4,?5,?6)",
                params![
                    kind,
                    subject.to_string(),
                    entry.agent,
                    program,
                    private,
                    entry.omitted
                ],
            )?;
        }
        Ok(())
    }

    /// Reads only the separately stored program string for an adopted terminal,
    /// never reading the private `session-environment` file during admission.
    pub(crate) fn adopted_terminal_program(
        &self,
        terminal: align52_proto::TerminalId,
        agent: &str,
    ) -> Result<Option<String>> {
        if let Some(program) =
            scoped_program(&self.db, "terminal", &terminal.uuid().to_string(), agent)?
        {
            return Ok(Some(program));
        }
        commands::read_program(&self.db, agent)
    }

    pub(crate) fn launch_command(
        &self,
        kind: &str,
        subject: Uuid,
        agent: &str,
    ) -> Result<Option<LaunchCommand>> {
        let command = scoped(&self.db, kind, &subject.to_string(), agent)?;
        if command.is_none() && crate::agents::omits_environment() {
            return scoped(&self.db, "legacy", "", agent);
        }
        Ok(command)
    }
}
