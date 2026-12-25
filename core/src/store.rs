//! The store: one SQLite file that only the core writes (design §3, §5).
//!
//! Every write happens in a [`Tx`]. Committing one takes the next revision,
//! stamps it on every row the transaction wrote, and returns the change a
//! subscribed client must be sent: the rows it can see afterwards that are
//! new or changed, whole, and the ids of rows it could see before and no
//! longer can. A read is a `Tx` that is dropped.
//!
//! The live rule (design §1): a thought is live unless it is finished (done or
//! failed, read, and with no changes pending) and [`LIVE_FINISHED`] newer
//! finished thoughts exist, newer meaning a greater id. A question or result
//! is live with its thought, a question without a thought always. A session
//! is live while it has not ended or while its current thought is live.
//! Projects, terminals, layouts, prefs and devices are always live. Thoughts
//! that left are paged back with [`Tx::history`].
//!
//! A record is stored as its serde document in a `data` column, beside the
//! columns the store keeps itself (`id`, `rev`, `live`) and the values only
//! the core reads (token and key hashes, request keys, result bodies). The
//! keys a query, a unique index or a foreign key needs are columns SQLite
//! reads from the document. So a field added to a record needs no migration,
//! and a document a newer build wrote reads here with the fields it does not
//! know ignored.

mod commands;
mod launch_commands;
pub use launch_commands::LaunchCommand;

use std::collections::BTreeMap;
use std::fmt;
use std::path::Path;

use crate::records::MAX_ROW;

use align52_proto::{
    AttemptId, Card, CardId, Change, Collection, CoreId, Device, DeviceId, HistoryPage, Isolate,
    Layout, Limit, Look, LookId, Outcome, Phase, Pref, PrefKey, PrefValue, Preview, PreviewId,
    Project, ProjectId, ProjectKind, Question, QuestionId, QuestionState, Reason, ResultId, Rev,
    Rows, Session, SessionId, SessionState, Set, Status, Terminal, TerminalId, TerminalState,
    Thought, ThoughtId, Time, TurnResult, Uuid, json_len,
};
use rusqlite::types::{FromSql, Type};
use rusqlite::{
    Connection, OpenFlags, OptionalExtension, Params, Row, ToSql, TransactionBehavior, ffi, params,
};
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::Value;

/// Finished thoughts kept live, newest first; older ones leave for history.
pub const LIVE_FINISHED: u32 = 200;

/// The schema, oldest first: entry `n` brings `user_version` from `n` to `n + 1`.
pub const MIGRATIONS: &[&str] = &[
    SCHEMA_V1,
    SCHEMA_V2,
    SCHEMA_V3,
    SCHEMA_V4,
    SCHEMA_V5,
    SCHEMA_V6,
    "",
    "",
    SCHEMA_HOME,
    "",
    "",
    "",
    "CREATE TABLE IF NOT EXISTS record_runs (run TEXT NOT NULL, project TEXT NOT NULL, first_id TEXT PRIMARY KEY,
     line TEXT NOT NULL, dirty INTEGER NOT NULL, finished INTEGER NOT NULL) STRICT;
     CREATE UNIQUE INDEX IF NOT EXISTS record_open ON record_runs(run) WHERE finished=0;
     CREATE INDEX IF NOT EXISTS record_pending ON record_runs(dirty) WHERE dirty=1;",
    // Rename the old default once. The person may choose that name again later.
    "UPDATE projects SET data=json_set(data,'$.name','Scratch'), rev=(SELECT rev+1 FROM meta)
       WHERE data->>'kind'='scratch' AND data->>'name'='Scratchpad';
     UPDATE meta SET rev=rev+1 WHERE changes()>0;",
    // Rebuild plan, “Routing”: these settings belonged to the retired placer.
    "DELETE FROM prefs WHERE id IN ('route_by', 'show_target');",
    "DELETE FROM prefs WHERE id='before_ending';",
    // “Terminals first”. These choices only styled the retired background surface.
    "DELETE FROM prefs WHERE id IN ('motion_style','motion_palette','motion_hue','motion_lumen');",
    "",
    SCHEMA_USAGE,
    SCHEMA_USAGE_STATS,
    "DELETE FROM prefs WHERE id='agent_roles';",
    "ALTER TABLE plan_options ADD COLUMN dev_command TEXT; ALTER TABLE plan_options ADD COLUMN preview_address TEXT;",
    "ALTER TABLE plan_options ADD COLUMN board_remind INTEGER NOT NULL DEFAULT 0;",
    // What Return did in the retired Composer.
    "DELETE FROM prefs WHERE id='return_sends';",
    SCHEMA_USAGE_LIMIT_HISTORY,
    "CREATE TABLE start_commands (agent TEXT PRIMARY KEY, program TEXT NOT NULL, private TEXT) STRICT;
     CREATE TABLE retired_credentials (name TEXT PRIMARY KEY) STRICT;
     INSERT INTO retired_credentials SELECT 'chatgpt' FROM prefs WHERE id='chatgpt';
     INSERT INTO retired_credentials
       SELECT m.data->>'$.value.address' FROM prefs m, prefs k, json_each(k.data,'$.value') key
       WHERE m.id='own_model' AND k.id='keys' AND key.value=m.data->>'$.value.address'
         AND (key.value LIKE 'https://%' OR key.value LIKE 'http://%')
         AND NOT EXISTS (SELECT 1 FROM prefs WHERE id='speech_by' AND data->>'$.value.server'=key.value);
     UPDATE prefs SET data=json_set(data,'$.value',json((SELECT json_group_array(value)
       FROM json_each(prefs.data,'$.value') WHERE value NOT IN (SELECT name FROM retired_credentials))))
       WHERE id='keys' AND EXISTS (SELECT 1 FROM json_each(prefs.data,'$.value')
         WHERE value IN (SELECT name FROM retired_credentials));",
    "CREATE TABLE launch_commands (kind TEXT NOT NULL, subject TEXT NOT NULL, agent TEXT NOT NULL,
       program TEXT NOT NULL, private TEXT, omitted INTEGER NOT NULL, PRIMARY KEY(kind,subject,agent)) STRICT;
     CREATE TRIGGER forget_terminal_command AFTER DELETE ON terminals BEGIN
       DELETE FROM launch_commands WHERE kind='terminal' AND subject=OLD.id; END;
     CREATE TRIGGER forget_thought_command AFTER DELETE ON thoughts BEGIN
       DELETE FROM launch_commands WHERE kind='thought' AND subject=OLD.id; END;",
    // Final 7 stored the initial sheet argument in agent terminals. Match
    // its actual input so a configured option on an empty launch stays intact.
    "UPDATE terminals AS term SET data=json_set(data,'$.argv[#-1]','[prompt]'),
       rev=(SELECT rev+1 FROM meta)
     WHERE data->>'kind'='agent' AND EXISTS (
       SELECT 1 FROM thoughts AS t
       WHERE t.session_id=term.id AND t.data->>'source'='sheet' AND length(t.data->>'text')>0
         AND term.data->>'$.argv[#-1]' IN (t.data->>'text',' '||(t.data->>'text'),'--prompt='||(t.data->>'text'))
     );
     UPDATE meta SET rev=rev+1 WHERE changes()>0;",
    SCHEMA_USAGE_ACCOUNTS,
    // “Drafts outlive their session”: the spans time cleans the board by, and when it first did.
    "ALTER TABLE plan_options ADD COLUMN draft_days INTEGER; ALTER TABLE plan_options ADD COLUMN bin_days INTEGER;
     CREATE TABLE board_tidy (project TEXT PRIMARY KEY, since INTEGER NOT NULL) STRICT;",
    // Remembered sandbox images replace the single `sandbox_image`: an existing image becomes remembered and last used.
    "UPDATE projects
       SET data=json_set(json_remove(data,'$.sandbox_image'),'$.sandbox_images',json_array(trim(data->>'$.sandbox_image'))),
           rev=(SELECT rev+1 FROM meta)
       WHERE data->>'$.sandbox_image' IS NOT NULL
         AND trim(data->>'$.sandbox_image')!=''
         AND json_type(data,'$.sandbox_images') IS NULL;
     UPDATE meta SET rev=rev+1 WHERE changes()>0;
     UPDATE projects
       SET data=json_remove(data,'$.sandbox_image'),
           rev=(SELECT rev+1 FROM meta)
       WHERE json_type(data,'$.sandbox_image') IS NOT NULL;
     UPDATE meta SET rev=rev+1 WHERE changes()>0;",
    // The host's bindings determine which folders share the same policy.
    // Keep an unlinked folder's original board options for when it leaves.
    "CREATE TABLE folder_options (project TEXT PRIMARY KEY, dev_command TEXT, preview_address TEXT) STRICT;
     INSERT INTO folder_options SELECT project,dev_command,preview_address FROM plan_options;
     ALTER TABLE plan_options DROP COLUMN dev_command;
     ALTER TABLE plan_options DROP COLUMN preview_address;
     ALTER TABLE plan_options ADD COLUMN network TEXT;
     CREATE TABLE place_policy (folder TEXT PRIMARY KEY, policy TEXT NOT NULL) STRICT;",
    // Retention is fixed. Keep the tidy start time and the ordered image history.
    "ALTER TABLE plan_options DROP COLUMN draft_days;
     ALTER TABLE plan_options DROP COLUMN bin_days;
     UPDATE projects
       SET data=json_remove(data,'$.aliases','$.sandbox_default'),
           rev=(SELECT rev+1 FROM meta)
       WHERE json_type(data,'$.aliases') IS NOT NULL
          OR json_type(data,'$.sandbox_default') IS NOT NULL;
     UPDATE meta SET rev=rev+1 WHERE changes()>0;",
];

/// A SHA-256 digest: of a device key, a session token or a call's arguments.
pub type Hash = [u8; 32];

/// Everything the store can fail with.
#[derive(Debug)]
pub enum Error {
    /// The file was written by a newer build; it was left as it was.
    Newer { found: u32, known: u32 },
    /// A migration failed and was rolled back; the file is at the version before it.
    Migration { version: u32, reason: String },
    /// A primary key or unique column already holds the value; SQLite names which.
    Duplicate(String),
    /// A reference names a row that does not exist, or a delete would leave one dangling.
    Reference,
    /// The row to change does not exist.
    NotFound,
    /// A row written takes this many bytes of JSON, more than one snapshot
    /// chunk carries (design §1); nothing was written.
    TooLarge(usize),
    /// A stored value this build cannot read back.
    Corrupt(String),
    /// A file beside the database could not be handled: the backup, or the log.
    Io(std::io::Error),
    /// Any other SQLite failure, such as a full disk.
    Sqlite(rusqlite::Error),
}

pub type Result<T, E = Error> = std::result::Result<T, E>;

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Error::Newer { found, known } => write!(
                f,
                "the database has schema {found}, written by a newer Align52; this build knows \
                 schema {known} and left the file untouched"
            ),
            Error::Migration { version, reason } => {
                write!(
                    f,
                    "migration to schema {version} failed and was rolled back: {reason}"
                )
            }
            Error::Duplicate(what) => write!(f, "already exists: {what}"),
            Error::Reference => f.write_str("a reference names a row that does not exist"),
            Error::NotFound => f.write_str("no such row"),
            Error::TooLarge(len) => write!(
                f,
                "the row would take {len} bytes; a row is at most {MAX_ROW}"
            ),
            Error::Corrupt(what) => write!(f, "unreadable stored value: {what}"),
            Error::Io(e) => write!(f, "{e}"),
            Error::Sqlite(e) => write!(f, "sqlite: {e}"),
        }
    }
}

impl std::error::Error for Error {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Error::Io(e) => Some(e),
            Error::Sqlite(e) => Some(e),
            _ => None,
        }
    }
}

impl From<rusqlite::Error> for Error {
    fn from(e: rusqlite::Error) -> Self {
        use rusqlite::Error as E;
        match &e {
            E::SqliteFailure(f, msg) => match f.extended_code {
                ffi::SQLITE_CONSTRAINT_PRIMARYKEY | ffi::SQLITE_CONSTRAINT_UNIQUE => {
                    Error::Duplicate(msg.clone().unwrap_or_default())
                }
                ffi::SQLITE_CONSTRAINT_FOREIGNKEY => Error::Reference,
                _ => Error::Sqlite(e),
            },
            E::FromSqlConversionFailure(..)
            | E::InvalidColumnType(..)
            | E::IntegralValueOutOfRange(..)
            | E::Utf8Error(..) => Error::Corrupt(e.to_string()),
            _ => Error::Sqlite(e),
        }
    }
}

impl From<serde_json::Error> for Error {
    fn from(e: serde_json::Error) -> Self {
        Error::Corrupt(e.to_string())
    }
}

/// An attempt to start a process, committed before the process is spawned (design §3).
#[derive(Clone, Debug, PartialEq)]
pub struct Attempt {
    pub id: AttemptId,
    pub kind: AttemptKind,
    pub args_hash: Hash,
    pub started: Time,
    pub outcome: Option<AttemptOutcome>,
}

/// What an attempt starts, and the record it starts it for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AttemptKind {
    Launch(ThoughtId),
    Resume(SessionId),
    Terminal(TerminalId),
    Settle(ThoughtId),
    /// A create, recorded under the record's id so a repeat is known (design §3).
    Capture(ThoughtId),
    Project(ProjectId),
}

#[derive(Clone, Debug, PartialEq)]
pub enum AttemptOutcome {
    /// The reply the first call got, which a repeat of it gets again.
    Reply(Outcome),
    /// The core stopped before an outcome was recorded.
    Interrupted,
}

/// The open database. Only one may be open per file; the core's lock sees to that.
pub struct Store {
    db: Connection,
    rev: u64,
    boot: u64,
    core: CoreId,
}

impl Store {
    pub(crate) fn collect_start_values(&self) -> Result<()> {
        commands::collect(&self.db)
    }

    pub(crate) fn retire_credentials(
        &self,
        data: &Path,
        vault: &dyn crate::secrets::Vault,
    ) -> Result<()> {
        let registration = data.join("chatgpt.json");
        let mut stmt = self.db.prepare("SELECT name FROM retired_credentials")?;
        let names = stmt
            .query_map([], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        if names.is_empty() && !registration.exists() {
            return Ok(());
        }
        if !crate::secrets::remote() {
            if names.iter().any(|name| name == "chatgpt") || registration.exists() {
                for part in 0..16 {
                    vault
                        .remove(&format!("chatgpt.{part}"))
                        .map_err(|why| Error::Io(std::io::Error::other(why)))?;
                }
            }
            for address in names.iter().filter(|name| *name != "chatgpt") {
                vault
                    .remove(address)
                    .map_err(|why| Error::Io(std::io::Error::other(why)))?;
            }
        }
        match std::fs::remove_file(registration) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(Error::Io(e)),
            _ => {}
        }
        self.db.execute("DELETE FROM retired_credentials", [])?;
        Ok(())
    }

    /// Read only the window theme before the host creates its first webview.
    /// The service's ordinary preference subscription supplies later changes.
    pub fn window_theme(db: &Path) -> Result<align52_proto::WindowTheme> {
        use align52_proto::WindowTheme;
        if !db.try_exists().map_err(Error::Io)? {
            return Ok(WindowTheme::Graphite);
        }
        let conn = Connection::open_with_flags(db, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        let value: Option<String> = conn
            .query_row("SELECT data FROM prefs WHERE id = 'theme'", [], |row| {
                row.get(0)
            })
            .optional()?;
        match value
            .map(|row| serde_json::from_str::<PrefValue>(&row))
            .transpose()?
        {
            Some(PrefValue::Theme(theme)) => Ok(theme),
            _ => Ok(WindowTheme::Graphite),
        }
    }

    /// An outside command in a worker can find the main project even when
    /// that project is itself a linked checkout. Read the existing record
    /// without booting the service or running its recovery or migrations.
    pub(crate) fn worker_project(db: &Path, worker: &Path) -> Result<Option<std::path::PathBuf>> {
        let conn = Connection::open_with_flags(db, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        let real = worker.canonicalize().map_err(Error::Io)?;
        let plain = crate::terminal::folder(real.clone());
        let folder:Option<String>=conn.query_row("SELECT projects.folder FROM thoughts JOIN projects ON thoughts.project_id=projects.id WHERE thoughts.data ->> '$.workdir.path' IN (?1, ?2) ORDER BY thoughts.id DESC LIMIT 1",
            [real.to_string_lossy(),plain.to_string_lossy()],|r|r.get(0)).optional()?;
        Ok(folder.map(Into::into))
    }

    /// Opens or creates the database, migrates it, starts a new boot and runs
    /// the recovery pass. Returns the change the recovery made, if any.
    /// `now` stamps the rows the recovery pass changes.
    pub fn open(path: &Path, now: Time) -> Result<(Store, Option<Change>)> {
        Self::open_with(path, MIGRATIONS, now)
    }

    /// [`Store::open`] with another schema list. Tests use it to prove that
    /// migrations are backed up and atomic.
    #[doc(hidden)]
    pub fn open_with(
        path: &Path,
        migrations: &[&str],
        now: Time,
    ) -> Result<(Store, Option<Change>)> {
        let known = migrations.len() as u32;
        if path.exists() {
            // Read-only, so a refused file is not even checkpointed.
            let probe = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
            let found = user_version(&probe)?;
            if found > known {
                return Err(Error::Newer { found, known });
            }
        }
        let mut db = Connection::open(path)?;
        let mode: String = db.pragma_update_and_check(None, "journal_mode", "WAL", |r| r.get(0))?;
        if !mode.eq_ignore_ascii_case("wal") {
            let why = format!("the file system refused a write-ahead log (journal mode {mode})");
            return Err(Error::Io(std::io::Error::other(why)));
        }
        db.pragma_update(None, "synchronous", "FULL")?;
        // Not F_FULLFSYNC on macOS (design §3): it made a commit, which holds
        // up the core's thread, a hundred times slower, and what a power cut
        // loses the recovery pass closes.
        db.pragma_update(None, "fullfsync", false)?;
        migrate(&mut db, path, migrations)?;
        db.pragma_update(None, "foreign_keys", true)?;

        let mut store = Store {
            db,
            rev: 0,
            boot: 0,
            core: CoreId::mint(),
        };
        let tx = store
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let created = tx.execute(
            "INSERT INTO meta (one, core_id, boot, rev) VALUES (1, ?1, 0, 0) ON CONFLICT DO NOTHING",
            [key(&store.core)?],
        )? == 1;
        let (core, boot, rev): (String, i64, i64) = tx.query_row(
            "UPDATE meta SET boot = boot + 1 RETURNING core_id, boot, rev",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )?;
        (store.core, store.boot, store.rev) = (parse(&core)?, boot as u64, rev as u64);
        if created {
            // Part of a new store, as its meta row is: it takes no revision.
            let (id, data) = document(&scratch(path, now)?)?;
            tx.execute(
                "INSERT INTO projects (id, rev, data) VALUES (?1, 0, ?2)",
                [id, data],
            )?;
        }
        let mut tx = Tx::new(tx, &mut store.rev, store.boot)?;
        tx.recover(now)?;
        if tx.db.table_exists(None, "record_runs")? {
            tx.interrupt_recorded_runs(now)?;
        }
        if crate::secrets::remote()
            && crate::agents::omits_environment()
            && tx.db.table_exists(None, "launch_commands")?
        {
            commands::retire_remote_prefixes(&mut tx)?;
        }
        let change = tx.commit()?;
        if store.db.table_exists(None, "start_commands")? {
            commands::collect(&store.db)?;
        }
        Ok((store, change))
    }

    /// One WAL snapshot for a background reader. Never run startup,
    /// recovery or BEGIN IMMEDIATE on this connection.
    pub(crate) fn snapshot<T>(path: &Path, read: impl FnOnce(&Tx) -> Result<T>) -> Result<T> {
        let mut db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        let tx = db.transaction()?;
        let (boot, mut rev) = tx.query_row("SELECT boot, rev FROM meta", [], |row| {
            Ok((row.get::<_, i64>(0)? as u64, row.get::<_, i64>(1)? as u64))
        })?;
        read(&Tx::new(tx, &mut rev, boot)?)
    }

    /// Starts a transaction. Dropping it without [`Tx::commit`] rolls it back.
    pub fn begin(&mut self) -> Result<Tx<'_>> {
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        Tx::new(tx, &mut self.rev, self.boot)
    }

    /// Takes the next revision for a change to a memory-only collection.
    /// It is not written: revisions order changes within one run of the core,
    /// and stored rows only ever carry revisions above the stored high-water mark.
    pub fn take_rev(&mut self) -> Result<Rev> {
        let rev = next(self.rev)?;
        self.rev = rev.get();
        Ok(rev)
    }

    /// The last revision taken.
    pub fn rev(&self) -> Rev {
        Rev::new(self.rev).unwrap_or(Rev::ZERO)
    }

    /// This run of the core: one more than the run before.
    pub fn boot(&self) -> u64 {
        self.boot
    }

    pub fn core_id(&self) -> CoreId {
        self.core
    }
}

/// The built-in project's name, as a person reads it everywhere.
pub const SCRATCHPAD: &str = "Scratch";

/// The one built-in scratch project (design §5), seeded with a new store.
/// Its folder is beside the database; no call removes it or changes its kind.
fn scratch(path: &Path, now: Time) -> Result<Project> {
    let dir = path.with_file_name("scratch");
    std::fs::create_dir_all(&dir).map_err(Error::Io)?;
    // As `project.add` keeps a folder: on Windows without the `\\?\` of a
    // canonical path, which is no folder a person knows or a program takes.
    let dir = crate::terminal::folder(std::fs::canonicalize(&dir).map_err(Error::Io)?);
    let folder = (dir.to_str())
        .ok_or_else(|| Error::Io(std::io::Error::other("the data folder's path is not text")))?;
    Ok(Project {
        id: crate::state::fresh(now)?,
        rev: Rev::ZERO,
        name: SCRATCHPAD.into(),
        folder: folder.into(),
        kind: ProjectKind::Scratch,
        color: String::new(),
        git: false,
        isolate: Isolate::Never,
        sandbox_images: Vec::new(),
        sandbox_network: None,
        open: true,
        available: true,
    })
}

fn next(rev: u64) -> Result<Rev> {
    Rev::new(rev + 1).ok_or_else(|| Error::Corrupt("the revision counter is exhausted".into()))
}

fn user_version(db: &Connection) -> Result<u32> {
    Ok(db.pragma_query_value(None, "user_version", |r| r.get(0))?)
}

fn migrate(db: &mut Connection, path: &Path, migrations: &[&str]) -> Result<()> {
    let found = user_version(db)?;
    let known = migrations.len() as u32;
    if found > known {
        return Err(Error::Newer { found, known });
    }
    if found == known {
        return Ok(());
    }
    if found > 0 {
        backup(db, path, found)?;
    }
    // Off so that a migration may rebuild a table; checked below before each commit.
    db.pragma_update(None, "foreign_keys", false)?;
    for (version, sql) in (1..).zip(migrations).skip(found as usize) {
        let failed = |e: rusqlite::Error| Error::Migration {
            version,
            reason: e.to_string(),
        };
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(failed)?;
        tx.execute_batch(sql).map_err(failed)?;
        if tx.prepare("PRAGMA foreign_key_check")?.exists([])? {
            return Err(Error::Migration {
                version,
                reason: "it leaves a reference to a missing row".into(),
            });
        }
        tx.pragma_update(None, "user_version", version)
            .map_err(failed)?;
        tx.commit().map_err(failed)?;
    }
    Ok(())
}

/// Copies the database beside itself as `<name>.v<version>.db` before a migration.
fn backup(db: &Connection, path: &Path, version: u32) -> Result<()> {
    copy(db, &path.with_extension(format!("v{version}.db")))
}

/// Copies the database whole to `to`, as it is now: the copy made before a
/// migration, and before the data folder is moved (`relocate`).
pub fn copy(db: &Connection, to: &Path) -> Result<()> {
    // VACUUM INTO refuses an existing file; one left by an earlier attempt is
    // a copy of this same version and is superseded.
    match std::fs::remove_file(to) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(Error::Io(e)),
        _ => {}
    }
    let to = to.to_str().ok_or_else(|| {
        Error::Io(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "the backup path is not UTF-8",
        ))
    })?;
    db.execute("VACUUM INTO ?1", [to])?;
    Ok(())
}

/// The tables clients see, in the order a change lists them.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
enum Table {
    Thoughts,
    Projects,
    Sessions,
    Terminals,
    Questions,
    Results,
    Layouts,
    Prefs,
    Devices,
    Previews,
    Looks,
    Cards,
}

impl Table {
    fn name(self) -> &'static str {
        match self {
            Table::Thoughts => "thoughts",
            Table::Projects => "projects",
            Table::Sessions => "sessions",
            Table::Terminals => "terminals",
            Table::Questions => "questions",
            Table::Results => "results",
            Table::Layouts => "layouts",
            Table::Prefs => "prefs",
            Table::Devices => "devices",
            Table::Previews => "previews",
            Table::Looks => "looks",
            Table::Cards => "cards",
        }
    }
}

/// A row seen by a commit: whether a client could see it before, and whether the transaction wrote it.
type Seen = BTreeMap<(Table, String), (bool, bool)>;

/// One transaction. Fields the store owns are ignored in the rows passed in:
/// `rev`, a thought's `live`, a session's `activity` and a question's `answer`.
pub struct Tx<'s> {
    db: rusqlite::Transaction<'s>,
    counter: &'s mut u64,
    rev: u64,
    boot: u64,
    /// Rows written so far, each with whether a client could see it before.
    wrote: BTreeMap<(Table, String), bool>,
}

impl<'s> Tx<'s> {
    fn new(db: rusqlite::Transaction<'s>, counter: &'s mut u64, boot: u64) -> Result<Self> {
        let rev = next(*counter)?.get();
        Ok(Tx {
            db,
            counter,
            rev,
            boot,
            wrote: BTreeMap::new(),
        })
    }

    /// Commits. Returns `None` when no record changed, which takes no revision.
    /// Otherwise the change's sets are empty only when every row it wrote is
    /// out of the live set.
    pub fn commit(mut self) -> Result<Option<Change>> {
        if self.wrote.is_empty() {
            self.db.commit()?;
            return Ok(None);
        }
        let mut seen: Seen = self
            .wrote
            .iter()
            .map(|(key, &before)| (key.clone(), (before, true)))
            .collect();
        if self.wrote.keys().any(|(t, _)| *t == Table::Thoughts) {
            for (id, live) in self.relive()? {
                for table in [Table::Sessions, Table::Questions, Table::Results] {
                    for (child, before) in self.children(table, &id)? {
                        seen.entry((table, child)).or_insert((before, false));
                    }
                }
                seen.entry((Table::Thoughts, id)).or_insert((!live, false));
            }
        }
        for (table, id) in seen.keys() {
            if let Some(sql) = follow(*table) {
                self.db.prepare_cached(sql)?.execute([id])?;
            }
        }
        let mut sets = Vec::new();
        macro_rules! emit {
            ($($table:ident),*) => {
                $(self.emit(&seen, Table::$table, Set::$table, &mut sets)?;)*
            };
        }
        emit!(
            Thoughts, Projects, Sessions, Terminals, Questions, Results, Layouts, Prefs, Devices,
            Previews, Looks, Cards
        );
        self.db
            .execute("UPDATE meta SET rev = ?1", [self.rev as i64])?;
        let Tx {
            db, counter, rev, ..
        } = self;
        db.commit()?;
        *counter = rev;
        Ok(Some(Change {
            rev: Rev::new(rev).unwrap_or(Rev::ZERO),
            snap: false,
            more: false,
            sets,
        }))
    }

    /// Brings every thought's live flag in line with the rule, stamping those
    /// that flip. Returns them with their new flag.
    fn relive(&mut self) -> Result<Vec<(String, bool)>> {
        let rev = self.rev as i64;
        // With fewer finished thoughts than the bound the cutoff is "", below every id.
        let cutoff: String = self
            .db
            .prepare_cached(
                "SELECT id FROM thoughts WHERE finished = 1 ORDER BY id DESC LIMIT 1 OFFSET ?1",
            )?
            .query_row([LIVE_FINISHED - 1], |r| r.get(0))
            .optional()?
            .unwrap_or_default();
        let mut flipped = Vec::new();
        for id in self.ids(
            "UPDATE thoughts SET live = 0, rev = ?1 \
             WHERE live = 1 AND finished = 1 AND id < ?2 RETURNING id",
            params![rev, cutoff],
        )? {
            flipped.push((id, false));
        }
        for id in self.ids(
            "UPDATE thoughts SET live = 1, rev = ?1 WHERE live = 0 AND finished = 0 RETURNING id",
            [rev],
        )? {
            flipped.push((id, true));
        }
        for id in self.ids(
            "UPDATE thoughts SET live = 1, rev = ?1 \
             WHERE live = 0 AND finished = 1 AND id >= ?2 RETURNING id",
            params![rev, cutoff],
        )? {
            flipped.push((id, true));
        }
        Ok(flipped)
    }

    fn children(&self, table: Table, thought: &str) -> Result<Vec<(String, bool)>> {
        let sql = format!(
            "SELECT id, live FROM {} WHERE thought_id = ?1",
            table.name()
        );
        let mut stmt = self.db.prepare_cached(&sql)?;
        let rows = stmt.query_map([thought], |r| Ok((r.get(0)?, r.get(1)?)))?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    /// Adds a table's rows to the change, refusing the transaction when a
    /// row it wrote, as a client would be sent it, is larger than a chunk:
    /// the one place every write passes.
    fn emit<R: DeserializeOwned + Serialize, I: DeserializeOwned>(
        &self,
        seen: &Seen,
        table: Table,
        wrap: fn(Rows<R, I>) -> Set,
        sets: &mut Vec<Set>,
    ) -> Result<()> {
        let mut rows = Rows {
            put: Vec::new(),
            del: Vec::new(),
        };
        for ((_, id), &(before, wrote)) in seen.iter().filter(|((t, _), _)| *t == table) {
            let found = self.select::<R>(table, "WHERE id = ?1", [id])?.pop();
            if let Some((row, _)) = &found
                && wrote
                && json_len(row) > MAX_ROW
            {
                return Err(Error::TooLarge(json_len(row)));
            }
            match found {
                Some((row, true)) => {
                    if wrote || !before {
                        rows.put.push(row);
                    }
                }
                _ if before => rows.del.push(parse(id)?),
                _ => {}
            }
        }
        if !rows.put.is_empty() || !rows.del.is_empty() {
            sets.push(wrap(rows));
        }
        Ok(())
    }

    fn ids(&self, sql: &str, params: impl Params) -> Result<Vec<String>> {
        let mut stmt = self.db.prepare_cached(sql)?;
        let rows = stmt.query_map(params, |r| r.get(0))?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    /// Runs a write whose statement returns whether a client could see the
    /// row before, and remembers the row. False when no row matched.
    fn write(&mut self, table: Table, id: &str, sql: &str, params: impl Params) -> Result<bool> {
        let before: Option<bool> = self
            .db
            .prepare_cached(sql)?
            .query_row(params, |r| r.get(0))
            .optional()?;
        if let Some(before) = before {
            self.wrote.entry((table, id.to_owned())).or_insert(before);
        }
        Ok(before.is_some())
    }

    /// Writes a record with a statement that binds its id, the revision and
    /// its [`document`] as ?1 to ?3 and `extra` after them; see [`Tx::write`].
    fn put(
        &mut self,
        table: Table,
        record: &impl Serialize,
        sql: &str,
        extra: &[&dyn ToSql],
    ) -> Result<bool> {
        let (id, data) = document(record)?;
        let rev = self.rev as i64;
        let base: [&dyn ToSql; 3] = [&id, &rev, &data];
        let params: Vec<_> = base.into_iter().chain(extra.iter().copied()).collect();
        self.write(table, &id, sql, params.as_slice())
    }

    fn insert(&mut self, table: Table, record: &impl Serialize) -> Result<()> {
        let sql = format!(
            "INSERT INTO {} (id, rev, data) VALUES (?1, ?2, ?3) RETURNING 0",
            table.name()
        );
        self.put(table, record, &sql, &[]).map(drop)
    }

    /// False when there is no such row.
    fn update(&mut self, table: Table, record: &impl Serialize) -> Result<bool> {
        let sql = format!(
            "UPDATE {} SET rev = ?2, data = ?3 WHERE id = ?1 RETURNING live",
            table.name()
        );
        self.put(table, record, &sql, &[])
    }

    /// Writes a row that is always live, inserting or replacing it.
    fn upsert(&mut self, table: Table, record: &impl Serialize) -> Result<()> {
        if !self.update(table, record)? {
            self.insert(table, record)?;
        }
        Ok(())
    }

    fn delete(&mut self, table: Table, id: &impl Serialize) -> Result<bool> {
        let sql = format!("DELETE FROM {} WHERE id = ?1 RETURNING live", table.name());
        let id = key(id)?;
        self.write(table, &id, &sql, [&id])
    }

    /// The recovery pass (design §3): nothing of an earlier boot still runs,
    /// so it closes what was left open and never opens or starts anything.
    fn recover(&mut self, now: Time) -> Result<()> {
        let keys = self
            .db
            .prepare("SELECT id FROM prefs")?
            .query_map([], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        for key in keys {
            if serde_json::from_value::<PrefKey>(Value::String(key.clone())).is_err() {
                self.db.execute("DELETE FROM prefs WHERE id=?1", [key])?;
            }
        }
        if let Some(Pref {
            value: PrefValue::AgentCommands(list),
            ..
        }) = self.pref(PrefKey::AgentCommands)?
            && self.start_commands()?.is_empty()
            && !list.is_empty()
        {
            self.put_pref(&PrefValue::AgentCommands(list))?;
        }
        let running = "WHERE state = 'running' AND boot < ?1";
        for t in self.all::<Terminal>(Table::Terminals, running, [self.boot as i64])? {
            self.update_terminal(&Terminal {
                state: TerminalState::Lost,
                ..t
            })?;
        }
        // A session lives only through a running terminal of this core; that
        // also ends one whose launch was committed but whose terminal never was.
        let orphaned = "WHERE state <> 'ended' AND NOT EXISTS \
             (SELECT 1 FROM terminals t WHERE t.id = sessions.terminal_id AND t.state = 'running')";
        for s in self.all::<Session>(Table::Sessions, orphaned, [])? {
            self.update_session(&Session {
                state: SessionState::Ended,
                lost: true,

                ..s
            })?;
        }
        let interrupted: Vec<Thought> = self.all(
            Table::Thoughts,
            "WHERE phase = 'working' AND NOT EXISTS \
             (SELECT 1 FROM sessions s WHERE s.id = thoughts.session_id AND s.state <> 'ended')",
            [],
        )?;
        // “No inbox”. The task retains its own words after an old routing prompt is removed.
        self.db.execute(
            "DELETE FROM questions WHERE data ->> 'source' = 'router'",
            [],
        )?;
        // Task weights were retired; any stored mapping is ignored and dropped.
        self.db
            .execute("DELETE FROM prefs WHERE id = 'agent_weights'", [])?;
        for q in self.open_questions()? {
            let ended = match q.session_id {
                Some(s) => self
                    .session(s)?
                    .is_some_and(|s| s.state == SessionState::Ended),
                None => false,
            };
            if q.session_id.is_none()
                || ended
                || interrupted.iter().any(|t| Some(t.id) == q.thought_id)
            {
                self.set_question_state(q.id, QuestionState::Withdrawn, None)?;
            }
        }
        // Every open question of these was just withdrawn, so none needs you.
        for t in interrupted {
            self.update_thought(&Thought {
                phase: Phase::Failed,
                reason: Some(Reason::Interrupted),
                status: Status::Failed,
                updated: now,
                ..t
            })?;
        }
        // “Cut list”: preserve the words of unsent tasks from older versions in For later.
        // Current captures either start in this transaction or are already notes.
        let waiting =
            "WHERE phase = 'routed' OR (phase = 'captured' AND data ->> 'mode' <> 'note')";
        for t in self.all::<Thought>(Table::Thoughts, waiting, [])? {
            self.update_thought(&Thought {
                mode: align52_proto::Mode::Note,
                phase: Phase::Captured,
                status: Status::Captured,
                placed: Some(align52_proto::Placed::Kept),
                project_id: None,
                card_id: None,
                session_id: None,
                hold_until: None,
                brief: None,
                route: None,
                updated: now,
                ..t
            })?;
        }
        self.db.execute(
            "UPDATE attempts SET outcome = '\"interrupted\"' WHERE outcome IS NULL",
            [],
        )?;
        // Every session of an earlier boot has just ended, so no event of one can count.
        self.db.execute("DELETE FROM seen_events", [])?;
        Ok(())
    }

    // Reads.

    /// The records a clause selects from a table, each with whether a client can see it.
    fn select<R: DeserializeOwned>(
        &self,
        table: Table,
        clause: &'static str,
        params: impl Params,
    ) -> Result<Vec<(R, bool)>> {
        let sql = format!("SELECT data, rev, live FROM {} {clause}", table.name());
        let mut stmt = self.db.prepare_cached(&sql)?;
        let rows = stmt.query_map(params, record)?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    fn all<R: DeserializeOwned>(
        &self,
        table: Table,
        clause: &'static str,
        params: impl Params,
    ) -> Result<Vec<R>> {
        let rows = self.select(table, clause, params)?;
        Ok(rows.into_iter().map(|(row, _)| row).collect())
    }

    fn one<R: DeserializeOwned>(
        &self,
        table: Table,
        clause: &'static str,
        params: impl Params,
    ) -> Result<Option<R>> {
        Ok(self.all(table, clause, params)?.into_iter().next())
    }

    fn get<R: DeserializeOwned>(&self, table: Table, id: &impl Serialize) -> Result<Option<R>> {
        self.one(table, "WHERE id = ?1", [key(id)?])
    }

    /// A value only the core reads, from the row with the id.
    fn value<T: FromSql>(&self, sql: &str, id: &impl Serialize) -> Result<Option<T>> {
        let mut stmt = self.db.prepare_cached(sql)?;
        Ok(stmt.query_row([key(id)?], |r| r.get(0)).optional()?)
    }

    pub fn thought(&self, id: ThoughtId) -> Result<Option<Thought>> {
        self.get(Table::Thoughts, &id)
    }

    /// The session's thoughts that are captured, routed or working, by the
    /// revision they were last written at. A follow-up waiting for its turn
    /// was last written when it was delivered, so they come in the order the
    /// session was given them, whatever ids their clients chose.
    pub fn thoughts_in_flight(&self, session: SessionId) -> Result<Vec<Thought>> {
        let clause = "WHERE session_id = ?1 AND phase IN ('captured', 'routed', 'working') \
                      ORDER BY rev";
        self.all(Table::Thoughts, clause, [key(&session)?])
    }

    /// A session's thoughts, the first first: the task it began with, and
    /// its latest turn last.
    pub fn turns(&self, session: SessionId) -> Result<Vec<Thought>> {
        self.all(
            Table::Thoughts,
            "WHERE session_id = ?1 ORDER BY id",
            [key(&session)?],
        )
    }

    /// The thoughts that ran somewhere, or are held to, the newest first, at
    /// most `limit`: where each task went in the end, after a switch, an
    /// Undo or an answer, which is what a project's earlier tasks are
    /// (design §8, "What a model is shown").
    pub fn ran(&self, limit: usize) -> Result<Vec<Thought>> {
        let clause = "WHERE phase IN ('routed', 'working', 'done', 'failed') \
                      ORDER BY id DESC LIMIT ?1";
        self.all(Table::Thoughts, clause, [limit as i64])
    }

    /// The summary of a thought's latest result, when it has one.
    pub fn summary(&self, thought: ThoughtId) -> Result<Option<String>> {
        let mut latest = self.db.prepare_cached(
            "SELECT data ->> 'summary' FROM results WHERE thought_id = ?1 ORDER BY id DESC LIMIT 1",
        )?;
        match latest.query_row([key(&thought)?], |r| r.get(0)) {
            Ok(summary) => Ok(summary),
            Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
            Err(e) => Err(e.into()),
        }
    }

    /// The live thoughts that went to a session and are working or ended,
    /// the last written first, each with the summary of its latest result:
    /// the recent exchanges a router is given (design §8).
    pub fn exchanges(&self, limit: usize) -> Result<Vec<(Thought, Option<String>)>> {
        let clause = "WHERE live = 1 AND session_id IS NOT NULL \
                      AND phase IN ('working', 'done', 'failed') ORDER BY rev DESC LIMIT ?1";
        let thoughts: Vec<Thought> = self.all(Table::Thoughts, clause, [limit as i64])?;
        let mut latest = self.db.prepare_cached(
            "SELECT data ->> 'summary' FROM results WHERE thought_id = ?1 ORDER BY id DESC LIMIT 1",
        )?;
        let mut exchanges = Vec::new();
        for t in thoughts {
            let summary = latest.query_row([key(&t.id)?], |r| r.get(0));
            let summary = match summary {
                Ok(summary) => Some(summary),
                Err(rusqlite::Error::QueryReturnedNoRows) => None,
                Err(e) => return Err(e.into()),
            };
            exchanges.push((t, summary));
        }
        Ok(exchanges)
    }

    pub fn project(&self, id: ProjectId) -> Result<Option<Project>> {
        self.get(Table::Projects, &id)
    }

    /// The project that holds a canonical folder.
    pub fn project_by_folder(&self, folder: &str) -> Result<Option<Project>> {
        self.one(Table::Projects, "WHERE folder = ?1", [folder])
    }

    /// Rebuildable index over board-bindings-v1. One offline policy cache per
    /// board on each runner, never one editable set per environment.
    pub(crate) fn index_places(
        &self,
        bindings: &BTreeMap<ProjectId, crate::plan::board::Saved>,
    ) -> Result<()> {
        self.db.execute("DELETE FROM place_policy", [])?;
        for (id, saved) in bindings {
            let b = &saved.bind;
            let policy = if b.member_target == b.board.owner {
                key(&b.owner_project_id)?
            } else {
                format!("board:{}", b.board.project)
            };
            self.db
                .execute("INSERT INTO place_policy VALUES(?1,?2)", [key(id)?, policy])?;
        }
        Ok(())
    }

    fn policy(&self, id: ProjectId) -> Result<String> {
        let folder = key(&id)?;
        Ok(self
            .db
            .query_row(
                "SELECT policy FROM place_policy WHERE folder=?1",
                [&folder],
                |r| r.get(0),
            )
            .optional()?
            .unwrap_or(folder))
    }

    pub(crate) fn network(&self, id: ProjectId) -> Result<align52_proto::SandboxNetwork> {
        let policy = self.policy(id)?;
        let value: Option<String> = self.db.query_row(
            "SELECT coalesce(
                (SELECT data ->> 'sandbox_network' FROM projects WHERE id=?1),
                (SELECT network FROM plan_options WHERE project=?1))",
            [policy],
            |r| r.get(0),
        )?;
        Ok(value.map(|s| parse(&s)).transpose()?.unwrap_or_default())
    }

    pub(crate) fn cache_network(
        &self,
        id: ProjectId,
        network: align52_proto::SandboxNetwork,
    ) -> Result<()> {
        self.db.execute(
            "UPDATE plan_options SET network=?2 WHERE project=?1",
            [self.policy(id)?, key(&network)?],
        )?;
        Ok(())
    }

    pub(crate) fn has_runs(&self, id: ProjectId) -> Result<bool> {
        let sql = "SELECT EXISTS(SELECT 1 FROM sessions WHERE project_id=?1 AND state <> 'ended')
                     OR EXISTS(SELECT 1 FROM terminals WHERE project_id=?1 AND state='running')";
        Ok(self.value(sql, &id)?.unwrap_or(false))
    }

    /// The legacy window reads a joined view of shared and folder settings.
    pub fn plan_settings(&self, id: ProjectId) -> Result<align52_proto::ProjectSettings> {
        Ok(self
            .db
            .query_row(
                "SELECT coalesce(agents_md,1),dev_command,preview_address,coalesce(board_remind,0)
                 FROM (SELECT ?1 AS folder, ?2 AS policy) LEFT JOIN folder_options f ON f.project=folder
                 LEFT JOIN plan_options p ON p.project=policy",
                [key(&id)?, self.policy(id)?],
                |r| {
                    use align52_proto::BoardLevel;
                    let enabled = r.get(0)?;
                    let level = match (enabled, r.get(3)?) {
                        (false, _) => BoardLevel::Off,
                        (true, false) => BoardLevel::Mention,
                        (true, true) => BoardLevel::Remind,
                    };
                    Ok(align52_proto::ProjectSettings {
                        agents_md: enabled,
                        board_level: Some(level),
                        dev_command: r.get(1)?,
                        preview_address: r.get(2)?,
                    })
                },
            )
            .optional()?
            .unwrap_or(align52_proto::ProjectSettings {
                agents_md: true,
                board_level: Some(align52_proto::BoardLevel::Mention),
                dev_command: None,
                preview_address: None,
            }))
    }

    pub fn put_plan_settings(
        &self,
        id: ProjectId,
        set: &align52_proto::ProjectSettings,
    ) -> Result<()> {
        self.put_folder_settings(id, set)?;
        self.db.execute(
            "INSERT INTO plan_options(project,in_git,agents_md,board_remind) VALUES (?1,1,?2,?3) ON CONFLICT(project) DO UPDATE SET agents_md=excluded.agents_md,board_remind=excluded.board_remind",
            rusqlite::params![self.policy(id)?, set.agents_md, set.level() == align52_proto::BoardLevel::Remind],
        )?;
        Ok(())
    }

    pub(crate) fn put_folder_settings(
        &self,
        id: ProjectId,
        set: &align52_proto::ProjectSettings,
    ) -> Result<()> {
        self.db.execute(
            "INSERT INTO folder_options VALUES (?1,?2,?3) ON CONFLICT(project) DO UPDATE SET dev_command=excluded.dev_command,preview_address=excluded.preview_address",
            rusqlite::params![key(&id)?,set.dev_command,set.preview_address],
        )?;
        Ok(())
    }

    /// When time first cleaned this project's board on this device: nothing that was on the board
    /// or in the idea bin before then counts as idle before then.
    pub fn tidy_since(&self, id: ProjectId) -> Result<Option<Time>> {
        Ok(self
            .db
            .query_row(
                "SELECT since FROM board_tidy WHERE project = ?1",
                [key(&id)?],
                |r| r.get::<_, i64>(0),
            )
            .optional()?
            .and_then(|ms| Time::new(u64::try_from(ms).ok()?)))
    }

    /// Remembers the first time once; a later call keeps the first.
    pub fn start_tidy(&self, id: ProjectId, now: Time) -> Result<()> {
        self.db.execute(
            "INSERT INTO board_tidy(project,since) VALUES (?1,?2) ON CONFLICT(project) DO NOTHING",
            rusqlite::params![key(&id)?, i64::try_from(now.get()).unwrap_or(i64::MAX)],
        )?;
        Ok(())
    }

    /// The sessions on this device that have not ended.
    pub(crate) fn running_sessions(&self) -> Result<std::collections::BTreeSet<SessionId>> {
        let sessions: Vec<Session> = self.all(Table::Sessions, "WHERE state <> 'ended'", [])?;
        Ok(sessions.into_iter().map(|s| s.id).collect())
    }

    /// How many sessions of `agent` on this device have not ended.
    pub(crate) fn running_sessions_of(&self, agent: &str) -> Result<usize> {
        let sessions: Vec<Session> = self.all(Table::Sessions, "WHERE state <> 'ended'", [])?;
        Ok(sessions.iter().filter(|s| s.agent == agent).count())
    }

    pub fn session(&self, id: SessionId) -> Result<Option<Session>> {
        self.get(Table::Sessions, &id)
    }

    /// The built-in scratch project.
    pub fn scratch(&self) -> Result<Option<Project>> {
        self.one(Table::Projects, "WHERE data ->> 'kind' = 'scratch'", [])
    }

    /// The newest session in a terminal that has not ended.
    pub fn terminal_session(&self, terminal: TerminalId) -> Result<Option<Session>> {
        let clause = "WHERE terminal_id = ?1 AND state <> 'ended' ORDER BY id DESC LIMIT 1";
        self.one(Table::Sessions, clause, [key(&terminal)?])
    }

    pub fn terminal(&self, id: TerminalId) -> Result<Option<Terminal>> {
        self.get(Table::Terminals, &id)
    }

    /// The terminal a session token was minted for.
    pub fn terminal_by_token(&self, token_hash: &Hash) -> Result<Option<Terminal>> {
        self.one(Table::Terminals, "WHERE token_hash = ?1", [token_hash])
    }

    pub fn question(&self, id: QuestionId) -> Result<Option<Question>> {
        self.get(Table::Questions, &id)
    }

    pub fn question_by_request(&self, request_key: &str) -> Result<Option<Question>> {
        self.one(Table::Questions, "WHERE request_key = ?1", [request_key])
    }

    /// The key a question was asked under, which only the core reads.
    pub fn request_key(&self, question: QuestionId) -> Result<Option<String>> {
        self.value("SELECT request_key FROM questions WHERE id = ?1", &question)
    }

    /// “Home” keeps only the latest observation of each period on this machine.
    pub fn put_usage(&self, usage: &align52_proto::PlanUsage) -> Result<bool> {
        let data = serde_json::to_string(usage)?;
        Ok(self.db.execute(
            "INSERT INTO plan_usage(agent,plan,data) VALUES (?1,?2,?3)
            ON CONFLICT(agent,plan) DO UPDATE SET data=excluded.data WHERE data != excluded.data
              AND (data->>'resets' IS NULL OR excluded.data->>'resets' IS NULL
                   OR excluded.data->>'resets' >= data->>'resets')",
            params![usage.agent, usage.plan, data],
        )? != 0)
    }

    pub fn usage(&self, now: Time) -> Result<Vec<align52_proto::PlanUsage>> {
        let mut stmt = self.db.prepare_cached(
            "SELECT data FROM plan_usage
            WHERE data->>'resets' IS NULL OR data->>'resets' > ?1 ORDER BY agent,plan",
        )?;
        let rows = stmt.query_map([now.get() as i64], |r| r.get::<_, String>(0))?;
        rows.map(|r| Ok(serde_json::from_str(&r?)?)).collect()
    }

    /// Every open question, oldest first.
    pub fn open_questions(&self) -> Result<Vec<Question>> {
        self.all(Table::Questions, "WHERE state = 'open' ORDER BY id", [])
    }

    /// An adopted session can share a shell terminal with another agent.
    pub fn prompt_question_open(&self, session: SessionId) -> Result<bool> {
        let sql = "SELECT EXISTS (SELECT 1 FROM questions q JOIN sessions s ON s.id = q.session_id
            WHERE q.state = 'open' AND (s.id = ?1 OR s.terminal_id =
                (SELECT terminal_id FROM sessions WHERE id = ?1)))";
        Ok(self.value(sql, &session)?.unwrap_or(false))
    }

    /// Whether a thought has an open question, read without loading one.
    pub fn asking(&self, thought: ThoughtId) -> Result<bool> {
        let sql =
            "SELECT EXISTS (SELECT 1 FROM questions WHERE thought_id = ?1 AND state = 'open')";
        Ok(self.value(sql, &thought)?.unwrap_or(false))
    }

    /// How many questions a session has open, and all sessions together.
    pub fn open_asked(&self, session: SessionId) -> Result<(usize, usize)> {
        let sql = "SELECT count(*) FILTER (WHERE session_id = ?1), count(*) FROM questions \
                   WHERE state = 'open' AND session_id IS NOT NULL";
        let mut stmt = self.db.prepare_cached(sql)?;
        let (mine, all): (i64, i64) =
            stmt.query_row([key(&session)?], |r| Ok((r.get(0)?, r.get(1)?)))?;
        Ok((mine as usize, all as usize))
    }

    /// A result's body, which is not part of the record.
    pub fn result_body(&self, id: ResultId) -> Result<Option<String>> {
        self.value("SELECT body FROM results WHERE id = ?1", &id)
    }

    pub fn layout(&self, project: ProjectId) -> Result<Option<Layout>> {
        self.get(Table::Layouts, &project)
    }

    pub fn pref(&self, key: PrefKey) -> Result<Option<Pref>> {
        self.get(Table::Prefs, &key)
    }

    /// A device with the hash of its key.
    pub fn device(&self, id: DeviceId) -> Result<Option<(Device, Hash)>> {
        let key_hash = self.value("SELECT key_hash FROM devices WHERE id = ?1", &id)?;
        Ok(self.get(Table::Devices, &id)?.zip(key_hash))
    }

    pub fn attempt(&self, id: AttemptId) -> Result<Option<Attempt>> {
        Ok(self.attempts("WHERE id = ?1", &id)?.pop())
    }

    /// A thought's settle attempts, its tidies among them, oldest first.
    pub fn settles(&self, thought: ThoughtId) -> Result<Vec<Attempt>> {
        self.attempts(
            "WHERE kind = 'settle' AND target = ?1 ORDER BY rowid",
            &thought,
        )
    }

    /// Thoughts whose worktree is not settled: its changes none or pending.
    pub fn worktrees(&self) -> Result<Vec<Thought>> {
        let clause = "WHERE data ->> '$.workdir.changes' IN ('none', 'pending')";
        self.all(Table::Thoughts, clause, [])
    }

    pub(crate) fn settled_worktrees(&self) -> Result<Vec<Thought>> {
        self.all(
            Table::Thoughts,
            "WHERE data ->> '$.workdir.changes' IN ('kept','discarded')",
            [],
        )
    }

    pub(crate) fn kept_in(&self, path: &str) -> Result<Option<ThoughtId>> {
        self.value("SELECT id FROM thoughts WHERE data ->> '$.workdir.path' = ?1 AND data ->> '$.workdir.changes' IN ('kept','discarded') ORDER BY rowid DESC LIMIT 1", &path)?.map(|s: String| parse(&s)).transpose()
    }

    /// The name each launch would give a new worktree: the last group of
    /// its attempt's id (`state::place`).
    pub fn launch_names(&self) -> Result<std::collections::BTreeSet<String>> {
        let sql = "SELECT substr(id, 25) FROM attempts WHERE kind = 'launch'";
        let mut stmt = self.db.prepare_cached(sql)?;
        let names = stmt.query_map([], |r| r.get::<_, String>(0))?;
        Ok(names.collect::<rusqlite::Result<_>>()?)
    }

    /// Whether a project is busy (design §7): one of its sessions starting
    /// or working, or one of its thoughts with changes waiting to be kept or
    /// discarded.
    pub fn busy(&self, project: ProjectId) -> Result<bool> {
        let sql = "SELECT EXISTS (SELECT 1 FROM sessions                        WHERE project_id = ?1 AND state IN ('starting', 'working'))                    OR EXISTS (SELECT 1 FROM thoughts                        WHERE project_id = ?1 AND data ->> '$.workdir.changes' = 'pending')";
        Ok(self.value(sql, &project)?.unwrap_or(false))
    }

    /// Whether anything is in a project but captured thoughts: a session of
    /// any state, or a thought placed there, running or ended there
    /// (`effects::unmake`).
    pub fn used(&self, project: ProjectId) -> Result<bool> {
        let sql = "SELECT EXISTS (SELECT 1 FROM sessions WHERE project_id = ?1) \
                   OR EXISTS (SELECT 1 FROM thoughts WHERE project_id = ?1 \
                   AND phase IN ('routed', 'working', 'done', 'failed'))";
        Ok(self.value(sql, &project)?.unwrap_or(false))
    }

    /// Whether a session that has not ended, or a running terminal, works
    /// in `folder` or a folder inside it.
    pub fn occupied(&self, folder: &str) -> Result<bool> {
        let inside = |cwd: &str| Path::new(cwd).starts_with(folder);
        let running = "WHERE state = 'running'";
        let terminals: Vec<Terminal> = self.all(Table::Terminals, running, [])?;
        Ok(
            self.has_live_session_in(Path::new(folder))?
                || terminals.iter().any(|t| inside(&t.cwd)),
        )
    }

    pub(crate) fn has_live_session_in(&self, folder: &Path) -> Result<bool> {
        let sessions: Vec<Session> = self.all(Table::Sessions, "WHERE state <> 'ended'", [])?;
        let folder = crate::terminal::folder(folder.into());
        Ok(sessions
            .into_iter()
            .any(|s| crate::terminal::folder(s.cwd.into()).starts_with(&folder)))
    }

    /// “Keeping work”. An idle agent may keep its terminal attached while its
    /// result is merged. Another running turn in the same copy must finish first.
    pub(crate) fn working_in(&self, folder: &str) -> Result<bool> {
        let sessions: Vec<Session> =
            self.all(Table::Sessions, "WHERE state IN ('starting','working')", [])?;
        Ok(sessions
            .iter()
            .any(|s| Path::new(&s.cwd).starts_with(folder)))
    }

    fn attempts(&self, clause: &str, of: &impl Serialize) -> Result<Vec<Attempt>> {
        let sql =
            format!("SELECT id, kind, target, args_hash, started, outcome FROM attempts {clause}");
        let mut stmt = self.db.prepare_cached(&sql)?;
        let rows = stmt.query_map([key(of)?], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get(3)?,
                r.get::<_, i64>(4)?,
                r.get::<_, Option<String>>(5)?,
            ))
        })?;
        let mut all = Vec::new();
        for row in rows {
            let (id, kind, target, args_hash, started, outcome) = row?;
            all.push(attempt(
                parse(&id)?,
                &kind,
                &target,
                args_hash,
                started,
                outcome,
            )?);
        }
        Ok(all)
    }
}

/// An attempt as its row holds it.
fn attempt(
    id: AttemptId,
    kind: &str,
    target: &str,
    args_hash: Hash,
    started: i64,
    outcome: Option<String>,
) -> Result<Attempt> {
    let kind = match kind {
        "launch" => AttemptKind::Launch(parse(target)?),
        "resume" => AttemptKind::Resume(parse(target)?),
        "terminal" => AttemptKind::Terminal(parse(target)?),
        "settle" => AttemptKind::Settle(parse(target)?),
        "capture" => AttemptKind::Capture(parse(target)?),
        "project" => AttemptKind::Project(parse(target)?),
        other => return Err(Error::Corrupt(format!("attempt kind {other}"))),
    };
    let outcome = match outcome {
        None => None,
        Some(text) => match serde_json::from_str::<Value>(&text)? {
            Value::String(s) if s == "interrupted" => Some(AttemptOutcome::Interrupted),
            reply => Some(AttemptOutcome::Reply(serde_json::from_value(reply)?)),
        },
    };
    Ok(Attempt {
        id,
        kind,
        args_hash,
        started: Time::new(started as u64)
            .ok_or_else(|| Error::Corrupt(format!("attempt start {started}")))?,
        outcome,
    })
}

impl Tx<'_> {
    /// Every live row of a stored collection, oldest first; `None` for one kept in memory.
    pub fn live(&self, c: Collection) -> Result<Option<Set>> {
        macro_rules! live {
            ($($table:ident),*) => {
                match c {
                    $(Collection::$table => Set::$table(Rows {
                        put: self.all(Table::$table, "WHERE live = 1 ORDER BY id", [])?,
                        del: Vec::new(),
                    }),)*
                    Collection::Glance | Collection::Agents | Collection::Dictations => {
                        return Ok(None);
                    }
                }
            };
        }
        Ok(Some(live!(
            Thoughts, Projects, Sessions, Terminals, Questions, Results, Layouts, Prefs, Devices,
            Previews, Looks, Cards
        )))
    }

    /// Thoughts that left the live set and are older than `before`, newest
    /// first, each followed by its questions and results in id order; with
    /// `after`, first those of `before` after that id. Rows are taken while
    /// their JSON stays within `budget` bytes, and at least one, so no thought
    /// makes a page too large, however many questions it has.
    pub fn history(
        &self,
        before: Option<ThoughtId>,
        after: Option<Uuid>,
        limit: Limit,
        budget: usize,
    ) -> Result<HistoryPage> {
        let mut page = HistoryPage {
            thoughts: Vec::new(),
            questions: Vec::new(),
            results: Vec::new(),
            after: None,
        };
        let mut size = 0;
        let mut fits = |len: usize| {
            let fits = size == 0 || size + len <= budget;
            size += if fits { len } else { 0 };
            fits
        };
        let before = before.map(|b| key(&b)).transpose()?;
        if let (Some(thought), Some(after)) = (&before, after)
            && !self.history_rows(thought, &key(&after)?, &mut page, &mut fits)?
        {
            return Ok(page);
        }
        // Every id sorts below "~", so no `before` means no bound.
        let older = "WHERE live = 0 AND finished = 1 AND id < ?1 ORDER BY id DESC LIMIT ?2";
        let params = params![before.as_deref().unwrap_or("~"), limit.get()];
        for t in self.all::<Thought>(Table::Thoughts, older, params)? {
            if !fits(json_len(&t)) {
                break;
            }
            let thought = key(&t.id)?;
            page.thoughts.push(t);
            if !self.history_rows(&thought, "", &mut page, &mut fits)? {
                break;
            }
        }
        Ok(page)
    }

    /// Takes a thought's questions and results with ids after `after` into
    /// `page` while they fit. False when one did not: the page then names
    /// the last taken in its `after`.
    fn history_rows(
        &self,
        thought: &str,
        after: &str,
        page: &mut HistoryPage,
        fits: &mut impl FnMut(usize) -> bool,
    ) -> Result<bool> {
        let mut rows = self.db.prepare_cached(
            "SELECT data, rev, live, id, 1 FROM questions \
             WHERE thought_id = ?1 AND id > ?2 \
             UNION ALL SELECT data, rev, live, id, 0 FROM results \
             WHERE thought_id = ?1 AND id > ?2 ORDER BY 4",
        )?;
        let mut rows = rows.query([thought, after])?;
        let mut last = None;
        while let Some(r) = rows.next()? {
            let taken = if r.get(4)? {
                take(record(r)?.0, &mut page.questions, fits)
            } else {
                take(record(r)?.0, &mut page.results, fits)
            };
            if !taken {
                page.after = Some(last.unwrap_or_default());
                return Ok(false);
            }
            last = Some(parse(&r.get::<_, String>(3)?)?);
        }
        Ok(true)
    }

    // Writes. An update or delete of a row that is not there is `NotFound`;
    // a failed write changes nothing, but the caller should drop the transaction.

    pub fn insert_thought(&mut self, t: &Thought) -> Result<()> {
        self.insert(Table::Thoughts, t)
    }

    pub fn update_thought(&mut self, t: &Thought) -> Result<()> {
        found(self.update(Table::Thoughts, t)?)
    }

    /// Finished thoughts last changed before `before`, oldest first and
    /// at most `most`, that nothing still needs (`state::prune`): no
    /// session that has not ended is at one as its turn, and none has a
    /// worktree not yet settled.
    pub fn expired(&self, before: Time, most: usize) -> Result<Vec<Thought>> {
        let clause = "WHERE finished = 1 AND data ->> 'updated' < ?1 \
             AND coalesce(data ->> '$.workdir.changes', '') NOT IN ('none', 'pending') \
             AND NOT EXISTS (SELECT 1 FROM sessions s \
                 WHERE s.thought_id = thoughts.id AND s.state <> 'ended') \
             ORDER BY id LIMIT ?2";
        self.all(
            Table::Thoughts,
            clause,
            params![before.get() as i64, most as i64],
        )
    }

    /// The sessions at a thought as their turn.
    pub fn sessions_at(&self, thought: ThoughtId) -> Result<Vec<Session>> {
        self.all(Table::Sessions, "WHERE thought_id = ?1", [key(&thought)?])
    }

    /// Ended sessions nothing refers to any more, at most `most`: at no
    /// thought, and the session of no thought, question or result.
    pub fn spent(&self, most: usize) -> Result<Vec<Session>> {
        let clause = "WHERE state = 'ended' AND thought_id IS NULL \
             AND NOT EXISTS (SELECT 1 FROM thoughts t WHERE t.session_id = sessions.id) \
             AND NOT EXISTS (SELECT 1 FROM questions q WHERE q.session_id = sessions.id) \
             AND NOT EXISTS (SELECT 1 FROM results r WHERE r.session_id = sessions.id) \
             ORDER BY id LIMIT ?1";
        self.all(Table::Sessions, clause, [most as i64])
    }

    /// Removes a session nothing refers to; one that is referred to is `Reference`.
    pub fn delete_session(&mut self, id: SessionId) -> Result<bool> {
        let session = key(&id)?;
        self.db
            .prepare_cached("DELETE FROM seen_events WHERE session_id = ?1")?
            .execute([&session])?;
        self.delete(Table::Sessions, &id)
    }

    /// Forgets the attempts made for a thought that is gone.
    pub fn delete_attempts(&mut self, thought: ThoughtId) -> Result<()> {
        self.db
            .prepare_cached("DELETE FROM attempts WHERE target = ?1")?
            .execute([key(&thought)?])?;
        Ok(())
    }

    /// Deletes a terminal's row, and with it the previews shown beside it;
    /// one a session refers to is `Reference`.
    pub fn delete_terminal(&mut self, id: TerminalId) -> Result<bool> {
        let key = key(&id)?;
        let named: bool = self
            .db
            .prepare_cached("SELECT EXISTS (SELECT 1 FROM sessions WHERE terminal_id = ?1)")?
            .query_row([&key], |r| r.get(0))?;
        if named {
            return Err(Error::Reference);
        }
        for preview in self.previews_of(id)? {
            self.delete_preview(preview.id)?;
        }
        self.delete(Table::Terminals, &id)
    }

    /// The previews shown beside a terminal, oldest first.
    pub fn previews_of(&self, terminal: TerminalId) -> Result<Vec<Preview>> {
        let clause = "WHERE terminal_id = ?1 ORDER BY id";
        self.all(Table::Previews, clause, [key(&terminal)?])
    }

    pub fn insert_preview(&mut self, p: &Preview) -> Result<()> {
        self.insert(Table::Previews, p)
    }

    /// “The picture panel”: preserve the panel tab when its terminal shows a new picture.
    pub fn delete_preview(&mut self, id: PreviewId) -> Result<bool> {
        self.delete(Table::Previews, &id)
    }

    // What Align52 knows of the person's projects (docs/projects-design.md).

    pub fn projects(&self) -> Result<Vec<Project>> {
        self.all(Table::Projects, "ORDER BY id", [])
    }

    /// When a thought last started in each project: the newest thought
    /// placed there that was launched.
    pub fn last_started(&self) -> Result<BTreeMap<ProjectId, Time>> {
        let sql = "SELECT project_id, max(data ->> 'updated') FROM thoughts \
                   WHERE project_id IS NOT NULL AND phase IN ('working', 'done', 'failed') \
                   GROUP BY project_id";
        let mut statement = self.db.prepare_cached(sql)?;
        let rows =
            statement.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))?;
        let mut last = BTreeMap::new();
        for row in rows {
            let (id, at) = row?;
            if let (Ok(id), Some(at)) = (parse::<ProjectId>(&id), Time::new(at as u64)) {
                last.insert(id, at);
            }
        }
        Ok(last)
    }

    /// The newest thought that has a place: where the last one went.
    pub fn last_placed(&self) -> Result<Option<Thought>> {
        let clause = "WHERE project_id IS NOT NULL OR data ->> 'card_id' IS NOT NULL \
                      ORDER BY id DESC LIMIT 1";
        self.one(Table::Thoughts, clause, [])
    }

    pub fn looks(&self) -> Result<Vec<Look>> {
        self.all(Table::Looks, "ORDER BY id", [])
    }

    pub fn look(&self, id: LookId) -> Result<Option<Look>> {
        self.one(Table::Looks, "WHERE id = ?1", [key(&id)?])
    }

    pub fn put_look(&mut self, l: &Look) -> Result<()> {
        self.upsert(Table::Looks, l)
    }

    /// False when there is no such look.
    pub fn delete_look(&mut self, id: LookId) -> Result<bool> {
        self.delete(Table::Looks, &id)
    }

    pub fn cards(&self) -> Result<Vec<Card>> {
        self.all(Table::Cards, "ORDER BY id", [])
    }
    pub fn card(&self, id: CardId) -> Result<Option<Card>> {
        self.one(Table::Cards, "WHERE id = ?1", [key(&id)?])
    }

    pub fn card_by_folder(&self, folder: &str) -> Result<Option<Card>> {
        self.one(Table::Cards, "WHERE folder = ?1", [folder])
    }

    /// Writes a card, inserting or replacing it.
    pub fn put_card(&mut self, c: &Card) -> Result<()> {
        self.upsert(Table::Cards, c)
    }

    /// False when there is no such card.
    pub fn delete_card(&mut self, id: CardId) -> Result<bool> {
        self.delete(Table::Cards, &id)
    }

    /// Replaces what `agent`'s history gave as earlier tasks: `(folder, when,
    /// text)`. Kept here and nowhere else: not a record, never sent to a client.
    pub fn replace_seeds(&mut self, agent: &str, seeds: &[(String, u64, String)]) -> Result<()> {
        self.db
            .prepare_cached("DELETE FROM seeds WHERE agent = ?1")?
            .execute([agent])?;
        let mut put = self.db.prepare_cached(
            "INSERT OR IGNORE INTO seeds (agent, folder, at, text) VALUES (?1, ?2, ?3, ?4)",
        )?;
        for (folder, at, text) in seeds {
            put.execute(rusqlite::params![agent, folder, *at as i64, text])?;
        }
        Ok(())
    }

    /// Forgets the earlier tasks of every agent not in `agents`.
    pub fn keep_seeds(&mut self, agents: &[String]) -> Result<()> {
        let mut stmt = self.db.prepare_cached("SELECT DISTINCT agent FROM seeds")?;
        let known: Vec<String> = stmt
            .query_map([], |r| r.get(0))?
            .collect::<Result<_, _>>()?;
        for agent in known.iter().filter(|a| !agents.contains(a)) {
            self.db
                .prepare_cached("DELETE FROM seeds WHERE agent = ?1")?
                .execute([agent])?;
        }
        Ok(())
    }

    /// The earlier tasks the agents' histories gave: `(folder, text)`, the
    /// newest first.
    pub fn seeds(&self) -> Result<Vec<(String, String)>> {
        let mut stmt = self
            .db
            .prepare_cached("SELECT folder, text FROM seeds ORDER BY at DESC, folder, text")?;
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    /// Whether a thought not yet started goes to the card.
    pub fn bound(&self, card: CardId) -> Result<bool> {
        let id = key(&card)?;
        let sql = "SELECT 1 FROM thoughts WHERE data ->> 'card_id' = ?1 \
                   AND data ->> 'project_id' IS NULL AND phase IN ('captured', 'routed')";
        Ok(self.db.prepare_cached(sql)?.exists([id])?)
    }

    /// Every project's folder: what the person opened in Align52.
    pub fn folders(&self) -> Result<Vec<String>> {
        self.ids("SELECT folder FROM projects ORDER BY id", [])
    }

    /// Whether a run of the thought was ever launched or a follow-up typed:
    /// a launch attempt was written for it (design §3).
    pub fn launched(&self, thought: ThoughtId) -> Result<bool> {
        Ok(self
            .db
            .prepare_cached(
                "SELECT EXISTS (SELECT 1 FROM attempts WHERE kind = 'launch' AND target = ?1)",
            )?
            .query_row([key(&thought)?], |r| r.get(0))?)
    }

    /// Removes a thought with its questions, their answers, and its results.
    /// A session whose current thought it is makes this `Reference`.
    pub fn delete_thought(&mut self, id: ThoughtId) -> Result<bool> {
        let key = key(&id)?;
        let named: bool = self
            .db
            .prepare_cached("SELECT EXISTS (SELECT 1 FROM sessions WHERE thought_id = ?1)")?
            .query_row([&key], |r| r.get(0))?;
        if named {
            return Err(Error::Reference);
        }
        for table in [Table::Questions, Table::Results] {
            let sql = format!(
                "DELETE FROM {} WHERE thought_id = ?1 RETURNING id, live",
                table.name()
            );
            let mut stmt = self.db.prepare_cached(&sql)?;
            let gone = stmt
                .query_map([&key], |r| {
                    Ok((r.get::<_, String>(0)?, r.get::<_, bool>(1)?))
                })?
                .collect::<Result<Vec<_>, _>>()?;
            drop(stmt);
            for (child, before) in gone {
                self.wrote.entry((table, child)).or_insert(before);
            }
        }
        self.delete(Table::Thoughts, &id)
    }

    pub fn insert_project(&mut self, p: &Project) -> Result<()> {
        self.insert(Table::Projects, p)
    }

    pub fn update_project(&mut self, p: &Project) -> Result<()> {
        found(self.update(Table::Projects, p)?)
    }

    pub fn insert_session(&mut self, s: &Session) -> Result<()> {
        self.insert(Table::Sessions, s)
    }

    pub fn update_session(&mut self, s: &Session) -> Result<()> {
        found(self.update(Table::Sessions, s)?)
    }

    /// Records a terminal of this boot, with the hash of its session token if it has one.
    pub fn insert_terminal(&mut self, t: &Terminal, token_hash: Option<&Hash>) -> Result<()> {
        let sql = "INSERT INTO terminals (id, rev, data, boot, token_hash) \
                   VALUES (?1, ?2, ?3, ?4, ?5) RETURNING 0";
        let boot = self.boot as i64;
        self.put(Table::Terminals, t, sql, &[&boot, &token_hash])
            .map(drop)
    }

    /// Updates a terminal and marks it as written by this boot; its token stays.
    pub fn update_terminal(&mut self, t: &Terminal) -> Result<()> {
        let sql =
            "UPDATE terminals SET rev = ?2, data = ?3, boot = ?4 WHERE id = ?1 RETURNING live";
        let boot = self.boot as i64;
        found(self.put(Table::Terminals, t, sql, &[&boot])?)
    }

    /// Reopens an existing terminal row on this boot with a fresh session token hash.
    pub fn reopen_terminal(&mut self, t: &Terminal, token_hash: &Hash) -> Result<()> {
        let sql = "UPDATE terminals SET rev = ?2, data = ?3, boot = ?4, token_hash = ?5 \
                   WHERE id = ?1 RETURNING live";
        let boot = self.boot as i64;
        found(self.put(Table::Terminals, t, sql, &[&boot, &token_hash])?)
    }

    /// Inserts a question under the asker's key, which no other question may hold.
    pub fn insert_question(&mut self, q: &Question, request_key: &str) -> Result<()> {
        let sql = "INSERT INTO questions (id, rev, data, request_key) \
                   VALUES (?1, ?2, ?3, ?4) RETURNING 0";
        self.put(Table::Questions, q, sql, &[&request_key])
            .map(drop)
    }

    /// Updates a question's state, and records `answered` when the agent went on.
    pub fn set_question_state(
        &mut self,
        id: QuestionId,
        state: QuestionState,
        answered: Option<Time>,
    ) -> Result<()> {
        let (rev, id) = (self.rev as i64, key(&id)?);
        let written = match answered {
            Some(at) => self.write(
                Table::Questions,
                &id,
                "UPDATE questions SET rev = ?1, data = json_set(data, '$.state', ?2, '$.answered', ?3) \
                 WHERE id = ?4 RETURNING live",
                params![rev, key(&state)?, at.get() as i64, id],
            )?,
            None => self.write(
                Table::Questions,
                &id,
                "UPDATE questions SET rev = ?1, data = json_set(data, '$.state', ?2) \
                 WHERE id = ?3 RETURNING live",
                params![rev, key(&state)?, id],
            )?,
        };
        found(written)
    }

    /// Stores a result; results never change.
    pub fn insert_result(&mut self, r: &TurnResult, body: &str) -> Result<()> {
        let sql = "INSERT INTO results (id, rev, data, body) VALUES (?1, ?2, ?3, ?4) RETURNING 0";
        self.put(Table::Results, r, sql, &[&body]).map(drop)
    }

    pub fn put_layout(&mut self, l: &Layout) -> Result<()> {
        self.upsert(Table::Layouts, l)
    }

    pub fn delete_layout(&mut self, project: ProjectId) -> Result<bool> {
        self.delete(Table::Layouts, &project)
    }

    pub(crate) fn last_agent(&self) -> Result<Option<String>> {
        Ok(self
            .db
            .query_row(
                "SELECT data->>'agent' FROM sessions ORDER BY rowid DESC LIMIT 1",
                [],
                |r| r.get(0),
            )
            .optional()?)
    }

    pub(crate) fn start_commands(&self) -> Result<Vec<align52_proto::AgentCommand>> {
        commands::list(&self.db)
    }

    pub fn put_pref(&mut self, value: &PrefValue) -> Result<()> {
        if let PrefValue::AgentCommands(list) = value {
            let previous = self.start_commands()?;
            if crate::secrets::remote() && crate::agents::omits_environment() {
                for entry in &previous {
                    if !list.contains(entry) {
                        self.db.execute(
                            "DELETE FROM launch_commands WHERE kind='legacy' AND agent=?1",
                            [&entry.agent],
                        )?;
                    }
                }
            }
            self.db.execute("DELETE FROM start_commands", [])?;
            let mut visible = list.clone();
            for entry in &mut visible {
                let old = previous.iter().find(|c| c.agent == entry.agent);
                let full =
                    crate::agents::restore_command(&entry.command, old.map(|c| c.command.as_str()));
                entry.command = commands::save(&self.db, &entry.agent, &full)?;
            }
            return self.upsert(Table::Prefs, &PrefValue::AgentCommands(visible));
        }
        self.upsert(Table::Prefs, value)
    }

    pub fn delete_pref(&mut self, pref: PrefKey) -> Result<bool> {
        if pref == PrefKey::AgentCommands {
            self.db
                .execute("DELETE FROM launch_commands WHERE kind='legacy'", [])?;
            self.db.execute("DELETE FROM start_commands", [])?;
        }
        self.delete(Table::Prefs, &pref)
    }

    /// Registers a device with the hash of its key.
    pub fn insert_device(&mut self, d: &Device, key_hash: &Hash) -> Result<()> {
        let sql =
            "INSERT INTO devices (id, rev, data, key_hash) VALUES (?1, ?2, ?3, ?4) RETURNING 0";
        self.put(Table::Devices, d, sql, &[key_hash]).map(drop)
    }

    /// Updates a device; its key stays.
    pub fn update_device(&mut self, d: &Device) -> Result<()> {
        found(self.update(Table::Devices, d)?)
    }

    /// Commits an attempt before its process is spawned; the same id twice is `Duplicate`.
    /// Attempts are not records, so writing one takes no revision.
    pub fn insert_attempt(&mut self, a: &Attempt) -> Result<()> {
        let (kind, target) = match a.kind {
            AttemptKind::Launch(t) => ("launch", key(&t)?),
            AttemptKind::Resume(s) => ("resume", key(&s)?),
            AttemptKind::Terminal(t) => ("terminal", key(&t)?),
            AttemptKind::Settle(t) => ("settle", key(&t)?),
            AttemptKind::Capture(t) => ("capture", key(&t)?),
            AttemptKind::Project(p) => ("project", key(&p)?),
        };
        self.db
            .prepare_cached(
                "INSERT INTO attempts (id, kind, target, args_hash, started, outcome) \
                 VALUES (?1, ?2, ?3, ?4, ?5, NULL)",
            )?
            .execute(params![
                key(&a.id)?,
                kind,
                target,
                a.args_hash,
                a.started.get() as i64
            ])?;
        if let Some(outcome) = &a.outcome {
            self.set_outcome(a.id, outcome)?;
        }
        Ok(())
    }

    /// Remembers that a session's event was applied; false when it already was.
    /// Not a record, so it takes no revision.
    pub fn see_event(&mut self, session: SessionId, event: &str) -> Result<bool> {
        let n = self
            .db
            .prepare_cached(
                "INSERT INTO seen_events (session_id, event) VALUES (?1, ?2) ON CONFLICT DO NOTHING",
            )?
            .execute(params![key(&session)?, event])?;
        Ok(n == 1)
    }

    /// Records the outcome of an attempt that has none; `NotFound` otherwise,
    /// since the first outcome is the one every repeat gets.
    pub fn set_outcome(&mut self, id: AttemptId, outcome: &AttemptOutcome) -> Result<()> {
        let text = match outcome {
            AttemptOutcome::Reply(reply) => serde_json::to_string(reply)?,
            AttemptOutcome::Interrupted => "\"interrupted\"".into(),
        };
        let n = self
            .db
            .prepare_cached("UPDATE attempts SET outcome = ?1 WHERE id = ?2 AND outcome IS NULL")?
            .execute(params![text, key(&id)?])?;
        if n == 0 {
            return Err(Error::NotFound);
        }
        Ok(())
    }
}

fn found(matched: bool) -> Result<()> {
    if matched {
        Ok(())
    } else {
        Err(Error::NotFound)
    }
}

/// The SQL that recomputes a row's live flag from its thought, for tables that follow one.
fn follow(table: Table) -> Option<&'static str> {
    Some(match table {
        Table::Sessions => {
            "UPDATE sessions SET live = (state <> 'ended' OR coalesce( \
             (SELECT live FROM thoughts t WHERE t.id = sessions.thought_id), 0)) WHERE id = ?1"
        }
        Table::Questions => {
            "UPDATE questions SET live = coalesce( \
             (SELECT live FROM thoughts t WHERE t.id = questions.thought_id), 1) WHERE id = ?1"
        }
        Table::Results => {
            "UPDATE results SET live = \
             (SELECT live FROM thoughts t WHERE t.id = results.thought_id) WHERE id = ?1"
        }
        _ => return None,
    })
}

// Documents. Ids and words are their wire text, so the database reads like
// the protocol.

/// A record's id, and its serde document without the fields the store keeps
/// as columns (`rev`, a thought's `live`), and with a session's memory-only
/// `activity` empty.
fn document(record: &impl Serialize) -> Result<(String, String)> {
    let Value::Object(mut doc) = serde_json::to_value(record)? else {
        return Err(Error::Corrupt("a record that is not an object".into()));
    };
    for field in ["rev", "live"] {
        doc.remove(field);
    }
    if let Some(activity) = doc.get_mut("activity") {
        *activity = Value::Array(Vec::new());
    }
    let Some(Value::String(id)) = doc.get("id") else {
        return Err(Error::Corrupt("a record without an id".into()));
    };
    Ok((id.clone(), serde_json::to_string(&doc)?))
}

/// Reads a row selected as `data, rev, live` into its record and whether a
/// client can see it. The fields [`document`] took out are written in front
/// of the document's own, so serde reads the record in one pass; it ignores
/// `live` on a record without one, as it does fields a newer build added.
fn record<R: DeserializeOwned>(r: &Row) -> rusqlite::Result<(R, bool)> {
    let (rev, live): (i64, bool) = (r.get(1)?, r.get(2)?);
    // A document is an object with at least an id; anything else fails to parse.
    let fields = r.get_ref(0)?.as_str()?.strip_prefix('{');
    let text = format!(
        r#"{{"rev":{rev},"live":{live},{}"#,
        fields.unwrap_or_default()
    );
    let record = serde_json::from_str(&text)
        .map_err(|e| rusqlite::Error::FromSqlConversionFailure(0, Type::Text, e.into()))?;
    Ok((record, live))
}

/// Adds a row to a page when it fits.
fn take<R: Serialize>(row: R, rows: &mut Vec<R>, fits: &mut impl FnMut(usize) -> bool) -> bool {
    let fits = fits(json_len(&row));
    if fits {
        rows.push(row);
    }
    fits
}

/// The wire text of an id or a word.
fn key(v: &impl Serialize) -> Result<String> {
    match serde_json::to_value(v)? {
        Value::String(s) => Ok(s),
        other => Err(Error::Corrupt(format!("{other} is not a key"))),
    }
}

fn parse<T: DeserializeOwned>(text: &str) -> Result<T> {
    Ok(serde_json::from_value(Value::String(text.to_owned()))?)
}

/// Schema version 1 (design §5): every table without a later-phase mark.
///
/// A record table holds the record's document in `data` and the store's
/// `live`: whether clients see the row, always for some tables, otherwise set
/// by each commit (a new row is not live until then). The columns after
/// `data` are read from it: the keys the core queries, constrains or
/// references. `finished` is the live rule's test of a thought, kept in an
/// index so the rule needs no scan.
const SCHEMA_V1: &str = r#"
CREATE TABLE meta (
    one INTEGER PRIMARY KEY CHECK (one = 1),
    core_id TEXT NOT NULL,
    boot INTEGER NOT NULL,
    rev INTEGER NOT NULL
) STRICT;

CREATE TABLE projects (
    id TEXT PRIMARY KEY,
    rev INTEGER NOT NULL,
    live INTEGER NOT NULL AS (1),
    data TEXT NOT NULL,
    folder TEXT NOT NULL UNIQUE AS (data ->> 'folder')
) STRICT;

CREATE TABLE devices (
    id TEXT PRIMARY KEY,
    rev INTEGER NOT NULL,
    live INTEGER NOT NULL AS (1),
    data TEXT NOT NULL,
    key_hash BLOB NOT NULL
) STRICT;

CREATE TABLE terminals (
    id TEXT PRIMARY KEY,
    rev INTEGER NOT NULL,
    live INTEGER NOT NULL AS (1),
    data TEXT NOT NULL,
    boot INTEGER NOT NULL,
    token_hash BLOB UNIQUE,
    project_id TEXT AS (data ->> 'project_id') REFERENCES projects (id),
    state TEXT NOT NULL AS (data ->> 'state')
) STRICT;

CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    rev INTEGER NOT NULL,
    live INTEGER NOT NULL DEFAULT 0,
    data TEXT NOT NULL,
    project_id TEXT NOT NULL AS (data ->> 'project_id') REFERENCES projects (id),
    terminal_id TEXT AS (data ->> 'terminal_id') REFERENCES terminals (id),
    thought_id TEXT AS (data ->> 'thought_id') REFERENCES thoughts (id),
    state TEXT NOT NULL AS (data ->> 'state')
) STRICT;
CREATE INDEX sessions_thought ON sessions (thought_id);
CREATE INDEX sessions_terminal ON sessions (terminal_id);

-- The ids of session events already applied (design §5: event ids are
-- deduplicated). Cleared at start, when every session of the boot before has ended.
CREATE TABLE seen_events (
    session_id TEXT NOT NULL REFERENCES sessions (id),
    event TEXT NOT NULL,
    PRIMARY KEY (session_id, event)
) STRICT, WITHOUT ROWID;

CREATE TABLE thoughts (
    id TEXT PRIMARY KEY,
    rev INTEGER NOT NULL,
    live INTEGER NOT NULL DEFAULT 0,
    data TEXT NOT NULL,
    project_id TEXT AS (data ->> 'project_id') REFERENCES projects (id),
    session_id TEXT AS (data ->> 'session_id') REFERENCES sessions (id),
    phase TEXT NOT NULL AS (data ->> 'phase'),
    finished INTEGER NOT NULL AS (phase IN ('done', 'failed') AND data ->> 'read'
        AND coalesce(data ->> '$.workdir.changes', '') <> 'pending')
) STRICT;
CREATE INDEX thoughts_finished ON thoughts (finished, id);
CREATE INDEX thoughts_live ON thoughts (live, finished, id);
CREATE INDEX thoughts_session ON thoughts (session_id);

CREATE TABLE questions (
    id TEXT PRIMARY KEY,
    rev INTEGER NOT NULL,
    live INTEGER NOT NULL DEFAULT 0,
    data TEXT NOT NULL,
    request_key TEXT NOT NULL UNIQUE,
    thought_id TEXT AS (data ->> 'thought_id') REFERENCES thoughts (id),
    session_id TEXT AS (data ->> 'session_id') REFERENCES sessions (id),
    state TEXT NOT NULL AS (data ->> 'state')
) STRICT;
CREATE INDEX questions_thought ON questions (thought_id);
CREATE INDEX questions_open ON questions (id) WHERE state = 'open';

-- Written once, apart from `delivered`; clients see it inside the question.
CREATE TABLE answers (
    question_id TEXT PRIMARY KEY REFERENCES questions (id) ON DELETE CASCADE,
    data TEXT NOT NULL,
    device_id TEXT AS (data ->> 'device_id') REFERENCES devices (id)
) STRICT;

CREATE TABLE results (
    id TEXT PRIMARY KEY,
    rev INTEGER NOT NULL,
    live INTEGER NOT NULL DEFAULT 0,
    data TEXT NOT NULL,
    body TEXT NOT NULL,
    thought_id TEXT NOT NULL AS (data ->> 'thought_id') REFERENCES thoughts (id),
    session_id TEXT AS (data ->> 'session_id') REFERENCES sessions (id)
) STRICT;
CREATE INDEX results_thought ON results (thought_id);

CREATE TABLE attempts (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    target TEXT NOT NULL,
    args_hash BLOB NOT NULL,
    started INTEGER NOT NULL,
    outcome TEXT
) STRICT;

CREATE TABLE layouts (
    id TEXT PRIMARY KEY REFERENCES projects (id),
    rev INTEGER NOT NULL,
    live INTEGER NOT NULL AS (1),
    data TEXT NOT NULL
) STRICT;

CREATE TABLE prefs (
    id TEXT PRIMARY KEY,
    rev INTEGER NOT NULL,
    live INTEGER NOT NULL AS (1),
    data TEXT NOT NULL
) STRICT;
"#;

/// What is shown beside a terminal (design §9, "Previews"): one row per
/// target and terminal, gone with the terminal's row.
const SCHEMA_V2: &str = r#"
CREATE TABLE previews (
    id TEXT PRIMARY KEY,
    rev INTEGER NOT NULL,
    live INTEGER NOT NULL AS (1),
    data TEXT NOT NULL,
    terminal_id TEXT NOT NULL AS (data ->> 'terminal_id') REFERENCES terminals (id),
    target TEXT NOT NULL AS (data ->> 'target'),
    UNIQUE (terminal_id, target)
) STRICT;
"#;

/// What Align52 knows of the person's projects (docs/projects-design.md):
/// the places it looks, and one card per folder. Neither is a project: no
/// right to read, show or open anything comes from them. Only new tables,
/// so every record of schema 2 is kept as it was.
const SCHEMA_V3: &str = r#"
CREATE TABLE looks (
    id TEXT PRIMARY KEY,
    rev INTEGER NOT NULL,
    live INTEGER NOT NULL AS (1),
    data TEXT NOT NULL,
    folder TEXT UNIQUE AS (data ->> 'folder'),
    agent TEXT UNIQUE AS (data ->> 'agent')
) STRICT;

CREATE TABLE cards (
    id TEXT PRIMARY KEY,
    rev INTEGER NOT NULL,
    live INTEGER NOT NULL AS (1),
    data TEXT NOT NULL,
    folder TEXT NOT NULL UNIQUE AS (data ->> 'folder')
) STRICT;
"#;

/// A consent to place thoughts by one agent (`route_by {agent, model,
/// terms}`) becomes an agreement that lists that agent alone, switched on,
/// to the same terms (design §8). A No (null) stays No.
const SCHEMA_V4: &str = r#"
UPDATE prefs SET data = json_set(data, '$.value', json_object(
    'agents', json_array(json_object(
        'agent', data ->> '$.value.agent',
        'model', data ->> '$.value.model',
        'on', json('true'))),
    'terms', coalesce(data ->> '$.value.terms', 0)))
WHERE id = 'route_by' AND data ->> '$.value.agent' IS NOT NULL;
"#;

/// The requests the person gave an agent outside Align52, as that agent's
/// history holds them, to start a project's earlier tasks with (`map`):
/// only text, a few per project and agent, kept apart from every record.
const SCHEMA_V5: &str = r#"
CREATE TABLE seeds (
    agent TEXT NOT NULL,
    folder TEXT NOT NULL,
    at INTEGER NOT NULL,
    text TEXT NOT NULL,
    PRIMARY KEY (agent, folder, text)
) STRICT;
"#;

const SCHEMA_V6: &str = "CREATE TABLE plan_options (project TEXT PRIMARY KEY, in_git INTEGER NOT NULL, agents_md INTEGER NOT NULL) STRICT;";

// “Package 28. Record”. The run and its pending file write commit together.
pub(crate) struct PendingRun {
    pub project: ProjectId,
    pub folder: String,
    pub first: String,
    pub line: align52_proto::ProjectRecord,
}

// The first ID lets a return replace its start even after the core restarts.
impl Tx<'_> {
    fn interrupt_recorded_runs(&self, now: Time) -> Result<()> {
        // Package 28. The old boot's working runs ended with their terminals.
        // Replace their start receipts even when the terminal never sent an exit.
        let mut open = self
            .db
            .prepare("SELECT first_id, line FROM record_runs WHERE finished=0")?;
        for row in open.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))? {
            let (first, raw) = row?;
            let mut line: align52_proto::ProjectRecord = serde_json::from_str(&raw)?;
            line.when = now;
            line.id = format!(
                "{:016}-{}",
                now.get(),
                align52_proto::BoardId::mint().uuid()
            );
            line.action = "interrupted".into();
            self.db.execute(
                "UPDATE record_runs SET line=?2, dirty=1, finished=1 WHERE first_id=?1",
                params![first, serde_json::to_string(&line)?],
            )?;
        }
        Ok(())
    }

    pub(crate) fn queue_run(
        &self,
        project: ProjectId,
        run: &str,
        line: &align52_proto::ProjectRecord,
        finished: bool,
    ) -> Result<()> {
        let json = serde_json::to_string(line)?;
        // A completed attempt may still be waiting for its folder. A retry of
        // that thought gets its own receipt even while the folder is offline.
        if self.db.execute(
            "UPDATE record_runs SET line=?2,dirty=1,finished=?3 WHERE run=?1 AND finished=0",
            params![run, json, finished],
        )? == 0
        {
            self.db.execute(
                "INSERT INTO record_runs VALUES (?1,?2,?3,?4,1,?5)",
                params![run, key(&project)?, line.id, json, finished],
            )?;
        }
        Ok(())
    }
    pub(crate) fn pending_runs(&self) -> Result<Vec<PendingRun>> {
        let mut q = self.db.prepare_cached(
            "SELECT r.project, p.data->>'folder', r.first_id, r.line
             FROM record_runs r JOIN projects p ON p.id=r.project
             WHERE r.dirty=1 AND p.data->>'kind'='folder'",
        )?;
        let rows = q.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get(1)?,
                r.get(2)?,
                r.get::<_, String>(3)?,
            ))
        })?;
        rows.map(|row| {
            let (project, folder, first, json) = row?;
            Ok(PendingRun {
                project: parse(&project)?,
                folder,
                first,
                line: serde_json::from_str(&json)?,
            })
        })
        .collect()
    }
    pub(crate) fn wrote_run(&self, first: &str) -> Result<()> {
        self.db.execute(
            "DELETE FROM record_runs WHERE first_id=?1 AND finished=1",
            [first],
        )?;
        self.db
            .execute("UPDATE record_runs SET dirty=0 WHERE first_id=?1", [first])?;
        Ok(())
    }
}

const SCHEMA_HOME: &str = "CREATE TABLE plan_usage (agent TEXT NOT NULL, plan TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(agent,plan)) STRICT;";

/// “Usage” (`usage.rs`): each followed file of an agent's with where its
/// reading stopped, the largest counts of each Claude Code message read, the
/// sessions and their turns, and each agent's limits. The readings these
/// agents' hooks gave before, one of which showed the size of one request
/// as usage, go.
const SCHEMA_USAGE: &str = "
CREATE TABLE usage_files (key TEXT PRIMARY KEY, data TEXT NOT NULL) STRICT;
CREATE TABLE usage_seen (key TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(key, id)) STRICT;
CREATE TABLE usage_sessions (agent TEXT NOT NULL, session TEXT NOT NULL, last INTEGER NOT NULL, data TEXT NOT NULL,
  PRIMARY KEY(agent, session)) STRICT;
CREATE INDEX usage_session_last ON usage_sessions(agent, last);
CREATE TABLE usage_turns (agent TEXT NOT NULL, session TEXT NOT NULL, turn TEXT NOT NULL, time INTEGER NOT NULL,
  data TEXT NOT NULL, PRIMARY KEY(agent, session, turn)) STRICT;
CREATE INDEX usage_turn_time ON usage_turns(time);
CREATE TABLE usage_limits (agent TEXT PRIMARY KEY, data TEXT NOT NULL) STRICT;
DELETE FROM plan_usage WHERE agent IN ('claude', 'codex', 'agy');
";

/// “Statistics” (`usage/stats.rs`): when each wait on the person began and
/// ended, and git's numbers of each commit of a project's last 31 days with
/// the head they were read at, so that a commit is read once.
const SCHEMA_USAGE_STATS: &str = "
CREATE TABLE IF NOT EXISTS usage_waits (id TEXT PRIMARY KEY, start INTEGER NOT NULL, end INTEGER, data TEXT NOT NULL) STRICT;
CREATE INDEX IF NOT EXISTS usage_wait_start ON usage_waits(start);
CREATE TABLE IF NOT EXISTS usage_commits (project TEXT NOT NULL, hash TEXT NOT NULL, time INTEGER NOT NULL,
  data TEXT NOT NULL, PRIMARY KEY(project, hash)) STRICT;
CREATE INDEX IF NOT EXISTS usage_commit_time ON usage_commits(project, time);
CREATE TABLE IF NOT EXISTS usage_heads (project TEXT PRIMARY KEY, head TEXT NOT NULL, read INTEGER NOT NULL) STRICT;
";

/// “Statistics” (`usage/limits.rs`): bounded history of limit readings per
/// agent and window, to measure how much of a window's used share happened
/// elsewhere.
const SCHEMA_USAGE_LIMIT_HISTORY: &str = "
CREATE TABLE IF NOT EXISTS usage_limit_history (
  agent TEXT NOT NULL,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  read INTEGER NOT NULL,
  percent REAL NOT NULL,
  resets INTEGER,
  PRIMARY KEY(agent, kind, name, read)
) STRICT;
";

/// “Usage” (`usage.rs`): limits and their readings by agent and account,
/// `''` where the agent named no account; and whom each agent's folder was
/// last signed in as, its key and name only.
pub(crate) const SCHEMA_USAGE_ACCOUNTS: &str = "
CREATE TABLE usage_limits_new (agent TEXT NOT NULL, account TEXT NOT NULL, data TEXT NOT NULL,
  PRIMARY KEY(agent, account)) STRICT;
INSERT INTO usage_limits_new SELECT agent, '', data FROM usage_limits;
DROP TABLE usage_limits;
ALTER TABLE usage_limits_new RENAME TO usage_limits;
CREATE TABLE usage_limit_history_new (
  agent TEXT NOT NULL,
  account TEXT NOT NULL,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  read INTEGER NOT NULL,
  percent REAL NOT NULL,
  resets INTEGER,
  PRIMARY KEY(agent, account, kind, name, read)
) STRICT;
INSERT INTO usage_limit_history_new SELECT agent, '', kind, name, read, percent, resets FROM usage_limit_history;
DROP TABLE usage_limit_history;
ALTER TABLE usage_limit_history_new RENAME TO usage_limit_history;
CREATE TABLE usage_accounts (agent TEXT NOT NULL, folder TEXT NOT NULL, key TEXT NOT NULL, name TEXT NOT NULL,
  PRIMARY KEY(agent, folder)) STRICT;
";

type Follows = std::collections::HashMap<String, crate::usage::read::Follow>;
type MessagesSeen = std::collections::HashMap<String, crate::usage::read::Count>;
/// A turn's part: its agent, session, key and figures.
pub(crate) type UsageTurnRow = (String, String, String, align52_proto::UsageTurn);

/// “Usage”: what the service keeps of the agents' own files. None of it is
/// a record clients subscribe to; `glance.usage` says when it changed.
impl Tx<'_> {
    pub(crate) fn usage_follows(&self) -> Result<Follows> {
        let mut q = self
            .db
            .prepare_cached("SELECT key, data FROM usage_files")?;
        let rows = q.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
        let mut out = Follows::new();
        for row in rows {
            let (key, data) = row?;
            // A document this build cannot read is read again from the file's start.
            if let Ok(follow) = serde_json::from_str(&data) {
                out.insert(key, follow);
            }
        }
        Ok(out)
    }

    pub(crate) fn usage_put_follow(
        &self,
        key: &str,
        follow: &crate::usage::read::Follow,
    ) -> Result<()> {
        self.db.execute(
            "INSERT INTO usage_files(key, data) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET data=excluded.data",
            params![key, serde_json::to_string(follow)?],
        )?;
        Ok(())
    }

    pub(crate) fn usage_seen(&self, key: &str) -> Result<MessagesSeen> {
        let mut q = self
            .db
            .prepare_cached("SELECT id, data FROM usage_seen WHERE key=?1")?;
        let rows = q.query_map([key], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        })?;
        let mut out = MessagesSeen::new();
        for row in rows {
            let (id, data) = row?;
            out.insert(id, serde_json::from_str(&data)?);
        }
        Ok(out)
    }

    pub(crate) fn usage_put_seen(
        &self,
        key: &str,
        seen: &[(String, crate::usage::read::Count)],
    ) -> Result<()> {
        let mut q = self.db.prepare_cached(
            "INSERT INTO usage_seen(key, id, data) VALUES (?1, ?2, ?3)
             ON CONFLICT(key, id) DO UPDATE SET data=excluded.data",
        )?;
        for (id, count) in seen {
            q.execute(params![key, id, serde_json::to_string(count)?])?;
        }
        Ok(())
    }

    pub(crate) fn usage_session(
        &self,
        agent: &str,
        session: &str,
    ) -> Result<Option<align52_proto::UsageSession>> {
        let data: Option<String> = self
            .db
            .query_row(
                "SELECT data FROM usage_sessions WHERE agent=?1 AND session=?2",
                [agent, session],
                |r| r.get(0),
            )
            .optional()?;
        data.map(|d| Ok(serde_json::from_str(&d)?)).transpose()
    }

    pub(crate) fn usage_put_session(&self, s: &align52_proto::UsageSession) -> Result<()> {
        self.db.execute(
            "INSERT INTO usage_sessions(agent, session, last, data) VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(agent, session) DO UPDATE SET last=excluded.last, data=excluded.data",
            params![
                s.agent,
                s.session,
                s.last.get() as i64,
                serde_json::to_string(s)?
            ],
        )?;
        Ok(())
    }

    /// The session of `agent` that last had a turn.
    pub(crate) fn usage_latest(&self, agent: &str) -> Result<Option<align52_proto::UsageSession>> {
        let data: Option<String> = self
            .db
            .query_row(
                "SELECT data FROM usage_sessions WHERE agent=?1 ORDER BY last DESC LIMIT 1",
                [agent],
                |r| r.get(0),
            )
            .optional()?;
        data.map(|d| Ok(serde_json::from_str(&d)?)).transpose()
    }

    /// Sessions whose last turn ended at or after `since`.
    pub(crate) fn usage_sessions_since(
        &self,
        since: u64,
    ) -> Result<Vec<align52_proto::UsageSession>> {
        let mut q = self
            .db
            .prepare_cached("SELECT data FROM usage_sessions WHERE last >= ?1")?;
        let rows = q.query_map([since as i64], |r| r.get::<_, String>(0))?;
        rows.map(|r| Ok(serde_json::from_str(&r?)?)).collect()
    }

    /// Adds `add` to a turn, which it creates the first time.
    pub(crate) fn usage_add_turn(
        &self,
        agent: &str,
        session: &str,
        turn: &str,
        add: &align52_proto::UsageTurn,
    ) -> Result<()> {
        let old: Option<String> = self
            .db
            .query_row(
                "SELECT data FROM usage_turns WHERE agent=?1 AND session=?2 AND turn=?3",
                [agent, session, turn],
                |r| r.get(0),
            )
            .optional()?;
        let mut t = add.clone();
        if let Some(old) = old {
            let old: align52_proto::UsageTurn = serde_json::from_str(&old)?;
            t.tokens.add(&old.tokens);
            t.time = t.time.min(old.time);
            t.end = t.end.max(old.end);
        }
        self.db.execute(
            "INSERT INTO usage_turns(agent, session, turn, time, data) VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(agent, session, turn) DO UPDATE SET time=excluded.time, data=excluded.data",
            params![agent, session, turn, t.time.get() as i64, serde_json::to_string(&t)?],
        )?;
        Ok(())
    }

    /// Forgets every turn of a session, which is about to be kept anew (`usage.keep`).
    pub(crate) fn usage_forget_turns(&self, agent: &str, session: &str) -> Result<()> {
        self.db.execute(
            "DELETE FROM usage_turns WHERE agent=?1 AND session=?2",
            [agent, session],
        )?;
        Ok(())
    }

    /// Every part of a turn that began in `[from, to)`, with its agent,
    /// session and turn.
    pub(crate) fn usage_turns(&self, from: u64, to: u64) -> Result<Vec<UsageTurnRow>> {
        let mut q = self.db.prepare_cached(
            "SELECT agent, session, turn, data FROM usage_turns WHERE time >= ?1 AND time < ?2 ORDER BY time",
        )?;
        let rows = q.query_map([from as i64, to as i64], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
            ))
        })?;
        rows.map(|r| {
            let (agent, session, turn, data) = r?;
            Ok((agent, session, turn, serde_json::from_str(&data)?))
        })
        .collect()
    }

    /// Every part of every turn of one session, ordered by start time.
    pub(crate) fn usage_session_turns(
        &self,
        agent: &str,
        session: &str,
    ) -> Result<Vec<(String, align52_proto::UsageTurn)>> {
        let mut q = self.db.prepare_cached(
            "SELECT turn, data FROM usage_turns WHERE agent=?1 AND session=?2 ORDER BY time",
        )?;
        let rows = q.query_map([agent, session], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        })?;
        rows.map(|r| {
            let (turn, data) = r?;
            Ok((turn, serde_json::from_str(&data)?))
        })
        .collect()
    }

    /// Every agent's limits, one row per account; an agent that named no
    /// account has one row.
    pub(crate) fn usage_limits(&self) -> Result<Vec<align52_proto::AgentLimits>> {
        let mut q = self
            .db
            .prepare_cached("SELECT data FROM usage_limits ORDER BY agent, account")?;
        let rows = q.query_map([], |r| r.get::<_, String>(0))?;
        rows.map(|r| Ok(serde_json::from_str(&r?)?)).collect()
    }

    pub(crate) fn usage_put_limits(&self, l: &align52_proto::AgentLimits) -> Result<()> {
        let account = l.account.as_ref().map_or("", |a| a.key.as_str());
        self.db.execute(
            "INSERT INTO usage_limits(agent, account, data) VALUES (?1, ?2, ?3)
             ON CONFLICT(agent, account) DO UPDATE SET data=excluded.data",
            params![l.agent, account, serde_json::to_string(l)?],
        )?;
        Ok(())
    }

    /// The account `key` takes the agent's limits that named no account,
    /// with their readings: they were its own, read before it was named.
    pub(crate) fn usage_adopt_limits(&self, agent: &str, key: &str) -> Result<()> {
        self.db.execute(
            "DELETE FROM usage_limits WHERE agent=?1 AND account=''",
            [agent],
        )?;
        self.db.execute(
            "UPDATE OR IGNORE usage_limit_history SET account=?2 WHERE agent=?1 AND account=''",
            [agent, key],
        )?;
        self.db.execute(
            "DELETE FROM usage_limit_history WHERE agent=?1 AND account=''",
            [agent],
        )?;
        Ok(())
    }

    /// Whom `agent` was last signed in as in `folder`.
    pub(crate) fn usage_account(
        &self,
        agent: &str,
        folder: &str,
    ) -> Result<Option<align52_proto::UsageAccount>> {
        let mut q = self
            .db
            .prepare_cached("SELECT key, name FROM usage_accounts WHERE agent=?1 AND folder=?2")?;
        let mut rows = q.query_map([agent, folder], |r| {
            Ok(align52_proto::UsageAccount {
                key: r.get(0)?,
                name: r.get(1)?,
            })
        })?;
        Ok(rows.next().transpose()?)
    }

    pub(crate) fn usage_put_account(
        &self,
        agent: &str,
        folder: &str,
        a: &align52_proto::UsageAccount,
    ) -> Result<()> {
        self.db.execute(
            "INSERT INTO usage_accounts(agent, folder, key, name) VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(agent, folder) DO UPDATE SET key=excluded.key, name=excluded.name",
            params![agent, folder, a.key, a.name],
        )?;
        Ok(())
    }

    /// Persists one limit reading for `(agent, account, kind, name)` and
    /// keeps at most [`crate::usage::limits::HISTORY_CAP`] newest readings
    /// for that window.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn usage_record_limit_reading(
        &self,
        agent: &str,
        account: &str,
        kind: align52_proto::LimitKind,
        name: &str,
        read: u64,
        percent: f64,
        resets: Option<u64>,
    ) -> Result<()> {
        let kind = crate::usage::limits::kind_key(kind);
        self.db.execute(
            "INSERT INTO usage_limit_history(agent, account, kind, name, read, percent, resets)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT(agent, account, kind, name, read)
             DO UPDATE SET percent=excluded.percent, resets=excluded.resets",
            params![
                agent,
                account,
                kind,
                name,
                read as i64,
                percent,
                resets.map(|r| r as i64)
            ],
        )?;
        self.db.execute(
            "DELETE FROM usage_limit_history
             WHERE agent=?1 AND account=?2 AND kind=?3 AND name=?4
               AND read NOT IN (
                 SELECT read FROM usage_limit_history
                 WHERE agent=?1 AND account=?2 AND kind=?3 AND name=?4
                 ORDER BY read DESC
                 LIMIT ?5
               )",
            params![
                agent,
                account,
                kind,
                name,
                crate::usage::limits::HISTORY_CAP as i64
            ],
        )?;
        Ok(())
    }

    /// Seeds a pre-existing limit reading into history if that timestamp is
    /// not yet present.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn usage_seed_limit_reading(
        &self,
        agent: &str,
        account: &str,
        kind: align52_proto::LimitKind,
        name: &str,
        read: u64,
        percent: f64,
        resets: Option<u64>,
    ) -> Result<()> {
        let kind = crate::usage::limits::kind_key(kind);
        self.db.execute(
            "INSERT OR IGNORE INTO usage_limit_history(agent, account, kind, name, read, percent, resets)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                agent,
                account,
                kind,
                name,
                read as i64,
                percent,
                resets.map(|r| r as i64)
            ],
        )?;
        Ok(())
    }

    /// When the agent's other accounts than `account` were read, oldest
    /// first: a reading of one between two of `account`'s means the person
    /// switched accounts in between.
    pub(crate) fn usage_other_accounts_read(&self, agent: &str, account: &str) -> Result<Vec<u64>> {
        let mut q = self.db.prepare_cached(
            "SELECT DISTINCT read FROM usage_limit_history
             WHERE agent=?1 AND account<>?2 ORDER BY read ASC",
        )?;
        let rows = q.query_map([agent, account], |r| r.get::<_, i64>(0))?;
        rows.map(|r| Ok(r?.max(0) as u64)).collect()
    }

    /// Persisted readings of one limit window, oldest first.
    pub(crate) fn usage_limit_history(
        &self,
        agent: &str,
        account: &str,
        kind: align52_proto::LimitKind,
        name: &str,
    ) -> Result<Vec<crate::usage::limits::LimitReading>> {
        let kind = crate::usage::limits::kind_key(kind);
        let mut q = self.db.prepare_cached(
            "SELECT read, percent, resets FROM usage_limit_history
             WHERE agent=?1 AND account=?2 AND kind=?3 AND name=?4
             ORDER BY read ASC",
        )?;
        let rows = q.query_map([agent, account, kind, name], |r| {
            let read: i64 = r.get(0)?;
            let percent: f64 = r.get(1)?;
            let resets: Option<i64> = r.get(2)?;
            Ok(crate::usage::limits::LimitReading {
                read: read.max(0) as u64,
                percent,
                resets: resets.map(|v| v.max(0) as u64),
            })
        })?;
        rows.collect::<std::result::Result<Vec<_>, _>>()
            .map_err(Into::into)
    }

    /// Forgets turns and sessions that ended before `turns`, and the files
    /// last read before `files`, which is earlier: a file not read since
    /// then has no turn left to count twice.
    pub(crate) fn usage_prune(&self, turns: u64, files: u64) -> Result<()> {
        self.db
            .execute("DELETE FROM usage_turns WHERE time < ?1", [turns as i64])?;
        self.db
            .execute("DELETE FROM usage_sessions WHERE last < ?1", [turns as i64])?;
        self.db.execute(
            "DELETE FROM usage_files WHERE data->>'read' < ?1",
            [files as i64],
        )?;
        self.db.execute(
            "DELETE FROM usage_seen WHERE key NOT IN (SELECT key FROM usage_files)",
            [],
        )?;
        self.db.execute(
            "DELETE FROM usage_waits WHERE end IS NOT NULL AND end < ?1",
            [turns as i64],
        )?;
        self.db
            .execute("DELETE FROM usage_commits WHERE time < ?1", [turns as i64])?;
        self.db.execute(
            "DELETE FROM usage_limit_history WHERE read < ?1",
            [turns as i64],
        )?;
        Ok(())
    }

    /// A wait that began on `question`, unless one on it is under way.
    /// True when it is new.
    pub(crate) fn usage_wait_began(
        &self,
        question: &str,
        w: &crate::usage::stats::Wait,
    ) -> Result<bool> {
        let n = self.db.execute(
            "INSERT INTO usage_waits(id, start, end, data) SELECT ?1, ?2, ?3, ?4
             WHERE NOT EXISTS (SELECT 1 FROM usage_waits WHERE data->>'question'=?5 AND end IS NULL)
             ON CONFLICT(id) DO NOTHING",
            params![
                format!("{question}@{}", w.start.get()),
                w.start.get() as i64,
                w.end.map(|e| e.get() as i64),
                serde_json::to_string(w)?,
                question,
            ],
        )?;
        Ok(n > 0)
    }

    /// Ends the wait under way on `question`. True when one did.
    pub(crate) fn usage_wait_ended(&self, question: &str, end: Time) -> Result<bool> {
        let n = self.db.execute(
            "UPDATE usage_waits SET end=?2, data=json_set(data, '$.end', ?2)
             WHERE data->>'question'=?1 AND end IS NULL",
            params![question, end.get() as i64],
        )?;
        Ok(n > 0)
    }

    /// The waits under way at some time in `[from, to)`.
    pub(crate) fn usage_waits(&self, from: u64, to: u64) -> Result<Vec<crate::usage::stats::Wait>> {
        let mut q = self.db.prepare_cached(
            "SELECT data FROM usage_waits WHERE start < ?2 AND (end IS NULL OR end >= ?1) ORDER BY start",
        )?;
        let rows = q.query_map([from as i64, to as i64], |r| r.get::<_, String>(0))?;
        rows.map(|r| Ok(serde_json::from_str(&r?)?)).collect()
    }

    /// The head of a project's git checkout whose commits are kept.
    pub(crate) fn usage_head(&self, project: ProjectId) -> Result<Option<String>> {
        Ok(self
            .db
            .query_row(
                "SELECT head FROM usage_heads WHERE project=?1",
                [key(&project)?],
                |r| r.get(0),
            )
            .optional()?)
    }

    /// Keeps the commits read at `head`; `replace` forgets the ones kept before.
    pub(crate) fn usage_put_commits(
        &self,
        project: ProjectId,
        head: &str,
        read: Time,
        replace: bool,
        commits: &[(String, crate::usage::stats::Commit)],
    ) -> Result<()> {
        let p = key(&project)?;
        if replace {
            self.db
                .execute("DELETE FROM usage_commits WHERE project=?1", [&p])?;
        }
        for (hash, c) in commits {
            self.db.execute(
                "INSERT INTO usage_commits(project, hash, time, data) VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(project, hash) DO UPDATE SET time=excluded.time, data=excluded.data",
                params![p, hash, c.time as i64, serde_json::to_string(c)?],
            )?;
        }
        self.db.execute(
            "INSERT INTO usage_heads(project, head, read) VALUES (?1, ?2, ?3)
             ON CONFLICT(project) DO UPDATE SET head=excluded.head, read=excluded.read",
            params![p, head, read.get() as i64],
        )?;
        Ok(())
    }

    /// When a project's commits were last read.
    pub(crate) fn usage_commits_read(&self, project: ProjectId) -> Result<Option<Time>> {
        let read: Option<i64> = self
            .db
            .query_row(
                "SELECT read FROM usage_heads WHERE project=?1",
                [key(&project)?],
                |r| r.get(0),
            )
            .optional()?;
        Ok(read.and_then(|r| Time::new(r as u64)))
    }

    /// A project's commits made in `[from, to)`.
    pub(crate) fn usage_commits(
        &self,
        project: ProjectId,
        from: u64,
        to: u64,
    ) -> Result<Vec<crate::usage::stats::Commit>> {
        let mut q = self.db.prepare_cached(
            "SELECT data FROM usage_commits WHERE project=?1 AND time >= ?2 AND time < ?3 ORDER BY time",
        )?;
        let rows = q.query_map(params![key(&project)?, from as i64, to as i64], |r| {
            r.get::<_, String>(0)
        })?;
        rows.map(|r| Ok(serde_json::from_str(&r?)?)).collect()
    }
}
