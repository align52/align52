//! Saved session environment values live in private files in the core's data directory.
//! Publish the harmless program and a new file reference together in the SQLite transaction.
//! An interrupted edit can leave only an unreferenced file, collected on the next start.
use super::{Connection, Error, OptionalExtension, Result};
use align52_proto::{AgentCommand, Uuid};
use std::io::Write;
use std::path::PathBuf;

fn directory(db: &Connection) -> Result<PathBuf> {
    let path = db
        .path()
        .ok_or_else(|| Error::Corrupt("Missing start-command directory.".into()))?;
    Ok(PathBuf::from(path).with_file_name("session-environment"))
}

fn file(db: &Connection, id: &str) -> Result<PathBuf> {
    let id = Uuid::parse_str(id)
        .map_err(|_| Error::Corrupt("Invalid start-command reference.".into()))?;
    Ok(directory(db)?.join(id.to_string()))
}

pub(super) fn separate<'a>(db: &Connection, command: &'a str) -> Result<(&'a str, Option<String>)> {
    let (assignments, tail) = crate::agents::assignments(command).map_err(Error::Corrupt)?;
    let prefix = &command[..command.len() - tail.len()];
    let reference = if assignments.is_empty() {
        None
    } else {
        let dir = directory(db)?;
        let mut builder = std::fs::DirBuilder::new();
        #[cfg(unix)]
        std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
        builder.recursive(true).create(&dir).map_err(Error::Io)?;
        let mut private = tempfile::NamedTempFile::new_in(&dir).map_err(Error::Io)?;
        private.write_all(prefix.as_bytes()).map_err(Error::Io)?;
        private.as_file().sync_all().map_err(Error::Io)?;
        let id = Uuid::new_v4().to_string();
        private
            .persist_noclobber(file(db, &id)?)
            .map_err(|e| Error::Io(e.error))?;
        Some(id)
    };
    Ok((tail, reference))
}

pub(super) fn save(db: &Connection, agent: &str, command: &str) -> Result<String> {
    let (tail, reference) = separate(db, command)?;
    db.execute(
        "INSERT INTO start_commands VALUES (?1,?2,?3)",
        rusqlite::params![agent, tail, reference],
    )?;
    crate::agents::public_command(command).map_err(Error::Corrupt)
}

pub(super) fn read(db: &Connection, agent: &str) -> Result<Option<String>> {
    let row: Option<(String, Option<String>)> = db
        .query_row(
            "SELECT program, private FROM start_commands WHERE agent=?1",
            [agent],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let Some((program, private)) = row else {
        return Ok(None);
    };
    join(db, program, private).map(Some)
}

/// Reads only the stored program string without opening any private
/// `session-environment` file on disk.
pub(super) fn read_program(db: &Connection, agent: &str) -> Result<Option<String>> {
    db.query_row(
        "SELECT program FROM start_commands WHERE agent=?1",
        [agent],
        |r| r.get(0),
    )
    .optional()
    .map_err(Into::into)
}

pub(super) fn join(db: &Connection, program: String, private: Option<String>) -> Result<String> {
    let Some(id) = private else {
        return Ok(program);
    };
    let mut prefix = std::fs::read_to_string(file(db, &id)?)
        .map_err(|_| Error::Corrupt("The agent’s saved environment could not be read.".into()))?;
    prefix.push_str(&program);
    Ok(prefix)
}

/// Earlier versions accepted a laptop's assignment before refusing its launch.
/// Remove that private reference and rebuild the public preference before the
/// remote core accepts a subscription. Keep only the reason for the start note.
pub(super) fn retire_remote_prefixes(tx: &mut super::Tx<'_>) -> Result<()> {
    let count = tx.db.execute(
        "INSERT OR REPLACE INTO launch_commands
        SELECT 'legacy','',agent,program,NULL,1 FROM start_commands WHERE private IS NOT NULL",
        [],
    )?;
    if count > 0 {
        tx.db.execute(
            "UPDATE start_commands SET private=NULL WHERE private IS NOT NULL",
            [],
        )?;
        let visible = list(&tx.db)?;
        tx.upsert(
            super::Table::Prefs,
            &align52_proto::PrefValue::AgentCommands(visible),
        )?;
    }
    Ok(())
}

pub(super) fn collect(db: &Connection) -> Result<()> {
    let dir = directory(db)?;
    if !dir.is_dir() {
        return Ok(());
    }
    let mut kept = db.prepare("SELECT 1 FROM start_commands WHERE private=?1 UNION ALL SELECT 1 FROM launch_commands WHERE private=?1")?;
    for entry in std::fs::read_dir(dir).map_err(Error::Io)? {
        let entry = entry.map_err(Error::Io)?;
        let name = entry.file_name();
        let Some(id) = name.to_str().filter(|s| Uuid::parse_str(s).is_ok()) else {
            continue;
        };
        if !kept.exists([id])? {
            std::fs::remove_file(entry.path()).map_err(Error::Io)?;
        }
    }
    Ok(())
}

pub(super) fn list(db: &Connection) -> Result<Vec<AgentCommand>> {
    let mut stmt = db.prepare("SELECT agent FROM start_commands ORDER BY rowid")?;
    let mut list = Vec::new();
    for agent in stmt.query_map([], |r| r.get::<_, String>(0))? {
        let agent = agent?;
        if let Some(command) = read(db, &agent)? {
            list.push(AgentCommand { agent, command });
        }
    }
    Ok(list)
}

#[cfg(all(test, feature = "fixtures"))]
mod tests {
    use crate::{
        secrets::{Memory, Vault},
        store::{MIGRATIONS, Store},
    };
    use align52_proto::{PrefKey, PrefValue, Time};
    use rusqlite::Connection;
    use serde_json::json;

    #[test]
    fn retiring_a_remote_assignment_keeps_only_the_program_and_omission_flag() {
        let folder = tempfile::tempdir().unwrap();
        let (mut store, _) = Store::open(&folder.path().join("core.db"), Time::ZERO).unwrap();
        let mut tx = store.begin().unwrap();
        tx.put_pref(&PrefValue::AgentCommands(vec![
            align52_proto::AgentCommand {
                agent: "fixture".into(),
                command: "OLD_KEY=private fixture --arg".into(),
            },
        ]))
        .unwrap();
        tx.commit().unwrap();
        let mut tx = store.begin().unwrap();
        super::retire_remote_prefixes(&mut tx).unwrap();
        tx.commit().unwrap();
        super::collect(&store.db).unwrap();
        let tx = store.begin().unwrap();
        let public = tx.pref(PrefKey::AgentCommands).unwrap().unwrap().value;
        assert_eq!(
            public,
            PrefValue::AgentCommands(vec![align52_proto::AgentCommand {
                agent: "fixture".into(),
                command: "fixture --arg".into()
            }])
        );
        let omitted: bool = tx
            .db
            .query_row(
                "SELECT omitted FROM launch_commands WHERE kind='legacy' AND agent='fixture'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert!(omitted);
        assert_eq!(
            folder
                .path()
                .join("session-environment")
                .read_dir()
                .unwrap()
                .count(),
            0
        );
    }

    #[test]
    fn upgrading_retires_model_credentials_and_preserves_a_shared_speech_key() {
        for shared in [false, true] {
            let folder = tempfile::tempdir().unwrap();
            let path = folder.path().join("core.db");
            // Schema 25 predates the retirement of model credentials.
            let previous = &MIGRATIONS[..25];
            drop(Store::open_with(&path, previous, Time::ZERO).unwrap());
            let model = "https://old-model.invalid";
            let speech = if shared {
                model
            } else {
                "https://speech.invalid"
            };
            let db = Connection::open(&path).unwrap();
            for (id, value) in [
                ("chatgpt", json!({"state":"signed_in"})),
                ("own_model", json!({"address":model,"model":"old"})),
                ("speech_by", json!({"server":speech,"model":"speech"})),
                (
                    "keys",
                    if shared {
                        json!([model])
                    } else {
                        json!([model, speech])
                    },
                ),
                ("future_unknown", json!({"old":true})),
            ] {
                db.execute(
                    "INSERT INTO prefs (id,rev,data) VALUES (?1,1,?2)",
                    [id, &json!({"id":id,"value":value}).to_string()],
                )
                .unwrap();
            }
            drop(db);
            let reg = folder.path().join("chatgpt.json");
            std::fs::write(&reg, b"{}").unwrap();
            let vault = Memory::default();
            for i in 0..16 {
                vault.set(&format!("chatgpt.{i}"), "old").unwrap();
            }
            vault.set(model, "old").unwrap();
            vault.set(speech, "keep").unwrap();
            let (mut store, _) = Store::open(&path, Time::ZERO).unwrap();
            store.retire_credentials(folder.path(), &vault).unwrap();
            assert!(!reg.exists());
            for i in 0..16 {
                assert!(vault.get(&format!("chatgpt.{i}")).unwrap().is_none());
            }
            assert_eq!(vault.get(speech).unwrap().as_deref(), Some("keep"));
            if !shared {
                assert!(vault.get(model).unwrap().is_none());
            }
            let count:i64=store.db.query_row("SELECT count(*) FROM prefs WHERE id IN ('future_unknown','chatgpt','own_model')",[],|row|row.get(0)).unwrap();
            assert_eq!(count, 0);
            let tx = store.begin().unwrap();
            assert_eq!(
                tx.pref(PrefKey::Keys).unwrap().unwrap().value,
                PrefValue::Keys(vec![speech.to_string()])
            );
        }
    }
}
