//! Bringing a person's agent setup from this computer to an environment
//! (agent-setup notes §3): Claude Code only, as proven.
//!
//! Three steps, each a call of its own. On this computer's core,
//! [`inventory`] looks at Claude Code's setup and [`plan`] turns it into
//! file writes and the agent's own commands. On the environment's core,
//! [`bring`] carries the plan out inside the agent's own configuration
//! folder there and nowhere else, and answers with what was brought
//! ([`Brought`]), in the words the person reads.
//!
//! What never travels: the sign-in, `~/.claude.json`'s identity, folder
//! trust and history, the variables of `settings.json` and every MCP
//! server's key (rules 6 and 8). Looking only reads files: it starts no
//! server, no hook and no sign-in (rule 3). Applying never overwrites what
//! the person put or changed there, and deletes nothing (rule 9); the
//! record it keeps beside the setup, `.a52-manifest.json`, says what
//! Align52 wrote, so that a later bring can update its own files (rule 7).
//! A machine used by other people gets no setup (rule 10).

use std::collections::{BTreeMap, BTreeSet};
use std::io;
use std::path::{Path, PathBuf};
use std::time::Duration;

use cap_fs_ext::DirExt;
use cap_std::fs::Dir;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};

/// The record of what Align52 wrote, in the agent's configuration folder.
pub const RECORD: &str = ".a52-manifest.json";

/// What the person reads under what was brought.
pub const STAYED: &str =
    "Sign-ins and detected keys stayed on this computer; key detection is best effort.";

/// Why a machine marked as used by other people gets no setup (rule 10).
pub const SHARED: &str = "Other people use this environment, so Align52 brings no setup to it.";

/// The settings keys that are brought, each merged by itself.
const SETTINGS: &[&str] = &["model", "permissions"];

/// The files and folders of the configuration folder that are brought.
const FILES: &[&str] = &["CLAUDE.md", "keybindings.json"];
const FOLDERS: &[&str] = &["skills", "agents", "commands"];

/// The largest file brought, so that a plan fits the frames of a call.
pub const MAX_FILE: usize = 256 << 10;
const MAX_FILES: usize = 2000;
const MAX_DEPTH: usize = 8;
/// The longest part of a path, with room for the temporary name beside it
/// within the 255 bytes a file name may have.
const MAX_NAME: usize = 200;
const MAX_RECORD: u64 = 4 << 20;

/// How long one of Claude Code's own commands may take there.
const STEP_LIMIT: Duration = Duration::from_secs(120);

/// Where Claude Code keeps its setup on one machine.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Home {
    /// Its configuration folder: `~/.claude`, or `CLAUDE_CONFIG_DIR`.
    pub folder: PathBuf,
    /// The file that holds its MCP servers beside the machine's identity:
    /// `~/.claude.json`, or `.claude.json` in `CLAUDE_CONFIG_DIR`. Only the
    /// servers are read from it, and nothing is written to it.
    pub servers: PathBuf,
}

impl Home {
    /// Claude Code's setup on the machine this core runs on.
    pub fn here() -> Home {
        let relocated = (!cfg!(feature = "fixtures"))
            .then(|| std::env::var_os("CLAUDE_CONFIG_DIR").filter(|v| !v.is_empty()))
            .flatten()
            .map(PathBuf::from);
        match relocated {
            Some(folder) => Home {
                servers: folder.join(".claude.json"),
                folder,
            },
            None => Home::under(&crate::terminal::home()),
        }
    }

    /// Claude Code's setup in the home folder `home`.
    pub fn under(home: &Path) -> Home {
        Home {
            folder: home.join(".claude"),
            servers: home.join(".claude.json"),
        }
    }
}

/// What Claude Code's setup on one machine is, with no secret in it: files
/// and settings by their hashes, servers by their names and what starts
/// them, variables and headers by their names only.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Inventory {
    /// Each file that is brought, by its path in the configuration folder
    /// (`/` between folders), with its SHA-256.
    pub files: BTreeMap<String, String>,
    /// Files too large to be brought, by their paths.
    #[serde(default)]
    pub large: Vec<String>,
    /// Links that lead outside the agent's folder, by their paths: left
    /// out, file or folder, and named.
    #[serde(default)]
    pub outside: Vec<String>,
    /// Each key of `settings.json` with the SHA-256 of its value, except
    /// `env`, which is named in `env_names` only.
    pub settings: BTreeMap<String, String>,
    /// The names of the variables `settings.json` sets.
    pub env_names: Vec<String>,
    pub marketplaces: Vec<Marketplace>,
    /// The plugins installed for the person (user scope); a project's own
    /// come with the project.
    pub plugins: Vec<Plugin>,
    /// The MCP servers set up for the person (user scope).
    pub servers: Vec<Server>,
}

/// A plugin marketplace Claude Code knows.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Marketplace {
    pub name: String,
    /// Where it comes from as Claude Code says: `github`, `git`, `url`,
    /// `directory`, …
    pub kind: String,
    /// What `claude plugin marketplace add` takes for it elsewhere: the
    /// repository or an `https` address. None for a folder on this
    /// computer, or an address that holds a key.
    pub source: Option<String>,
}

/// A plugin installed for the person.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Plugin {
    /// `<plugin>@<marketplace>`.
    pub id: String,
    pub enabled: bool,
}

/// An MCP server set up for the person.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Server {
    pub name: String,
    #[serde(flatten)]
    pub definition: Definition,
    /// The names of the variables it is given; their values stay here.
    pub env: Vec<String>,
    /// The names of the headers it sends; their values stay here.
    pub headers: Vec<String>,
    /// Its command line or address holds a key: the definition above is
    /// then empty, and the server is not brought.
    pub holds_key: bool,
}

impl Server {
    /// Whether it needs its key on that machine: it has variables or
    /// headers, whose values never travel.
    pub fn needs_key(&self) -> bool {
        !self.env.is_empty() || !self.headers.is_empty()
    }
}

use align52_proto::call::{self, Call};
pub use align52_proto::setup::{
    BringPlan, Brought, Definition, PART_LIMIT, Plan, PlanPage, PlanPart, Step, Write,
};
use align52_proto::{Code, Control, Error};

use crate::calls::{self, Cx};

/// Whether `step` is one Align52 runs: names that cannot be taken for an
/// option, a source that is a repository or an `https` address, a
/// definition of a known kind.
fn check_step(step: &Step) -> Result<(), String> {
    let ok = match step {
        Step::Marketplace { name, source } => named(name) && sourced(source),
        Step::Plugin { id } => id
            .split_once('@')
            .is_some_and(|(plugin, market)| named(plugin) && named(market)),
        Step::Server { name, definition } => named(name) && defined(definition),
    };
    if ok {
        Ok(())
    } else {
        Err(format!(
            "Align52 does not {}: it is not well formed.",
            step.what()
        ))
    }
}

/// What Align52 wrote into a configuration folder: each file's path with
/// its SHA-256, and each `settings.json` key with the SHA-256 of its value.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Record {
    #[serde(default)]
    pub schema: u32,
    #[serde(default)]
    pub files: BTreeMap<String, String>,
    #[serde(default)]
    pub settings: BTreeMap<String, String>,
}

/// The inventory of Claude Code's setup on the machine this core runs on.
/// It only reads files: it runs no program, so it starts no server, no
/// hook and no sign-in.
pub fn inventory() -> Inventory {
    inventory_of(&Home::here())
}

/// The plan that brings the setup of the machine this core runs on, as
/// `inventory` ([`inventory`]) describes it, to an environment. Files are
/// read again for their text.
pub fn plan(inventory: &Inventory) -> Plan {
    plan_from(&Home::here(), inventory)
}

/// Carries out `plan` (or one of its [`Plan::parts`]) on the machine this
/// core runs on, an environment: files go into Claude Code's configuration
/// folder only, `settings.json` takes the plan's keys one by one, and
/// Claude Code's own commands add marketplaces, plugins and servers that are
/// not there yet. `shared`, the environment's switch on this computer
/// (other people use this machine), refuses it all with [`SHARED`].
///
/// An error is a sentence for the person. A refusal (a shared machine, a
/// path that would leave the folder, a step not well formed) comes before
/// anything is written; a step that fails is said in [`Brought::failed`]
/// and the others still run.
pub fn bring(plan: &Plan, shared: bool) -> Result<Brought, String> {
    apply(&Home::here(), plan, shared, &mut run_claude)
}

/// Part `part` of the plan that brings the setup of the machine this core
/// runs on, cut so that each part fits one call ([`PART_LIMIT`]).
pub fn plan_part(part: u32) -> Result<PlanPage, String> {
    let parts = plan(&inventory()).parts(PART_LIMIT);
    let count = u32::try_from(parts.len()).unwrap_or(u32::MAX);
    let plan = (parts.into_iter().nth(part as usize))
        .ok_or("That part of the plan is not there. Read the plan again.")?;
    Ok(PlanPage {
        plan,
        part,
        parts: count,
    })
}

/// `setup.plan`: on this computer's core, a part of the plan that brings
/// its setup, read off the core's thread.
pub(crate) fn plan_call(cx: &mut Cx, args: PlanPart) -> Option<Control> {
    calls::off_thread::<call::SetupPlan, _>(
        cx,
        move || plan_part(args.part),
        |_, made| made.map_err(Error::from),
    )
}

/// `setup.bring`: on an environment's core, applies a part of a plan
/// there, off the core's thread. A sandbox gets no setup: its core is not
/// the person's machine, and what is in it is not theirs to keep.
pub(crate) fn bring_call(cx: &mut Cx, args: BringPlan) -> Option<Control> {
    let refused = if std::env::var("ALIGN52_SANDBOX").as_deref() == Ok("1") {
        Some("A sandbox gets no setup: Align52 brings one only to an environment.")
    } else if !crate::secrets::remote() {
        Some("Align52 brings a setup only to an environment, not to this computer.")
    } else {
        None
    };
    if let Some(why) = refused {
        let denied = Error::new(Code::Denied, why);
        return Some(<call::SetupBring as Call>::reply(cx.id, Err(denied)));
    }
    calls::off_thread::<call::SetupBring, _>(
        cx,
        move || bring(&args.plan, args.shared),
        |_, brought| brought.map_err(Error::from),
    )
}

/// The inventory of Claude Code's setup in `home`.
pub fn inventory_of(home: &Home) -> Inventory {
    let mut inventory = Inventory::default();
    let mut paths = Vec::new();
    for file in FILES {
        match inside(&home.folder, file) {
            Ok(Some(meta)) if meta.is_file() => paths.push((*file).to_owned()),
            Err(()) => inventory.outside.push((*file).to_owned()),
            _ => {}
        }
    }
    for folder in FOLDERS {
        walk(&home.folder, folder, 0, &mut paths, &mut inventory.outside);
    }
    for path in paths {
        let full = home.folder.join(&path);
        if std::fs::metadata(&full).is_ok_and(|m| m.len() > MAX_FILE as u64) {
            inventory.large.push(path);
        } else if let Ok(bytes) = std::fs::read(&full) {
            inventory.files.insert(path, sha(&bytes));
        }
    }

    let settings = object_inside(&home.folder, "settings.json", Some(&mut inventory.outside));
    for (key, value) in &settings {
        match key.as_str() {
            "env" => {
                let names = value.as_object().map(|env| env.keys().cloned().collect());
                let mut names: Vec<String> = names.unwrap_or_default();
                names.sort();
                inventory.env_names = names;
            }
            _ => {
                inventory
                    .settings
                    .insert(key.clone(), sha(value.to_string().as_bytes()));
            }
        }
    }

    let known = object_inside(
        &home.folder,
        "plugins/known_marketplaces.json",
        Some(&mut inventory.outside),
    );
    for (name, entry) in known {
        let source = entry.get("source");
        let kind = source.and_then(|s| s.get("source")).and_then(Value::as_str);
        let kind = kind.unwrap_or("unknown").to_owned();
        let field = |key: &str| source.and_then(|s| s.get(key)).and_then(Value::as_str);
        let source = match kind.as_str() {
            "github" => field("repo").map(str::to_owned),
            "git" | "url" => field("url").map(str::to_owned),
            _ => None,
        };
        let source = source.filter(|s| sourced(s));
        inventory
            .marketplaces
            .push(Marketplace { name, kind, source });
    }

    let enabled = settings.get("enabledPlugins").and_then(Value::as_object);
    let installed = object_inside(
        &home.folder,
        "plugins/installed_plugins.json",
        Some(&mut inventory.outside),
    );
    let installed = installed.get("plugins").and_then(Value::as_object);
    for (id, entries) in installed.into_iter().flatten() {
        let user = |entry: &Value| entry.get("scope").and_then(Value::as_str) == Some("user");
        if !entries.as_array().is_some_and(|list| list.iter().any(user)) {
            continue;
        }
        let on = enabled.and_then(|e| e.get(id)).and_then(Value::as_bool);
        inventory.plugins.push(Plugin {
            id: id.clone(),
            enabled: on == Some(true),
        });
    }

    let global = servers_object(home, Some(&mut inventory.outside));
    let servers = global.get("mcpServers").and_then(Value::as_object);
    for (name, entry) in servers.into_iter().flatten() {
        inventory.servers.push(server(name, entry));
    }
    // In the same order whatever order the files hold them in.
    inventory.marketplaces.sort_by(|a, b| a.name.cmp(&b.name));
    inventory.plugins.sort_by(|a, b| a.id.cmp(&b.id));
    inventory.servers.sort_by(|a, b| a.name.cmp(&b.name));
    inventory
}

/// The plan that brings the setup in `home`, as `inventory` describes it.
pub fn plan_from(home: &Home, inventory: &Inventory) -> Plan {
    let mut plan = Plan::default();
    for path in inventory.files.keys() {
        if check_path(path).is_err() {
            plan.left
                .push(format!("{path} has a name Align52 does not bring."));
            continue;
        }
        let Ok(bytes) = std::fs::read(home.folder.join(path)) else {
            continue;
        };
        if bytes.len() > MAX_FILE {
            plan.left.push(too_large(path));
            continue;
        }
        match String::from_utf8(bytes) {
            // No sign-in and no key is copied: a file that holds one stays,
            // by the same test as a server's definition.
            Ok(text) if text.contains("PRIVATE KEY-----") => plan
                .left
                .push(format!("{path} holds a private key, so it is not brought.")),
            Ok(text) if holds_key(&text) => plan
                .left
                .push(format!("{path} holds a key, so it is not brought.")),
            Ok(text) => plan.files.push(Write {
                path: path.clone(),
                text,
            }),
            Err(_) => plan
                .left
                .push(format!("{path} is not text, so it is not brought.")),
        }
    }
    plan.left
        .extend(inventory.large.iter().map(|path| too_large(path)));
    plan.left.extend(inventory.outside.iter().map(|path| {
        format!("{path} is a link that leads outside Claude Code’s folder, so it is not brought.")
    }));

    let settings = object_inside(&home.folder, "settings.json", None);
    for key in SETTINGS {
        let Some(value) = settings.get(*key) else {
            continue;
        };
        if *key != "model" && holds_key(&value.to_string()) {
            plan.left.push(format!(
                "The {key} of settings.json hold a key, so they are not brought."
            ));
            continue;
        }
        if *key == "permissions" {
            let (cleaned, stripped) = strip_bypass_permissions(value);
            if stripped {
                plan.left.push(
                    "bypassPermissions in settings.json stays on this computer, so it is not brought."
                        .into(),
                );
            }
            if let Some(clean) = cleaned {
                plan.settings.insert((*key).to_owned(), clean);
            }
            continue;
        }
        plan.settings.insert((*key).to_owned(), value.clone());
    }
    if !inventory.env_names.is_empty() {
        plan.left.push(
            "The variables of settings.json stay on this computer, since they can hold keys."
                .into(),
        );
    }

    let mut markets = BTreeSet::new();
    for market in &inventory.marketplaces {
        match &market.source {
            Some(source) if named(&market.name) => {
                markets.insert(market.name.as_str());
                plan.steps.push(Step::Marketplace {
                    name: market.name.clone(),
                    source: source.clone(),
                });
            }
            _ => plan.left.push(format!(
                "The marketplace {} is on this computer only, so it is not brought.",
                market.name
            )),
        }
    }
    for plugin in inventory.plugins.iter().filter(|p| p.enabled) {
        let market = plugin.id.split_once('@').map(|(_, market)| market);
        let step = Step::Plugin {
            id: plugin.id.clone(),
        };
        if market.is_some_and(|m| markets.contains(m)) && check_step(&step).is_ok() {
            plan.steps.push(step);
        } else {
            plan.left.push(format!(
                "The plugin {} comes from a marketplace that is not brought.",
                plugin.id
            ));
        }
    }
    for server in &inventory.servers {
        let step = Step::Server {
            name: server.name.clone(),
            definition: server.definition.clone(),
        };
        if server.holds_key {
            plan.left.push(format!(
                "The MCP server {} has a key in what starts it, so it is not brought.",
                server.name
            ));
            continue;
        }
        if check_step(&step).is_err() {
            plan.left.push(format!(
                "The MCP server {} is not set up in a way Align52 can bring.",
                server.name
            ));
            continue;
        }
        if server.needs_key() {
            plan.needs_key.push(server.name.clone());
        }
        plan.steps.push(step);
    }
    plan
}

/// Carries out `plan` in `home` with `run` taking Claude Code's steps: the
/// whole of [`bring`], with the runner given.
pub fn apply(
    home: &Home,
    plan: &Plan,
    shared: bool,
    run: &mut dyn FnMut(&Step) -> Result<(), String>,
) -> Result<Brought, String> {
    if shared {
        return Err(SHARED.into());
    }
    for write in &plan.files {
        check_path(&write.path)?;
        if write.text.len() > MAX_FILE {
            return Err(too_large(&write.path));
        }
    }
    if let Some(key) = plan
        .settings
        .keys()
        .find(|k| !SETTINGS.contains(&k.as_str()))
    {
        return Err(format!("Align52 does not bring the setting {key}."));
    }
    if plan
        .settings
        .get("permissions")
        .is_some_and(has_bypass_permissions)
    {
        return Err("Align52 does not bring bypassPermissions in settings.json.".into());
    }
    for step in &plan.steps {
        check_step(step)?;
    }
    let mut brought = Brought {
        left: plan.left.clone(),
        ..Brought::default()
    };
    let unwritten = |e: io::Error| {
        format!(
            "Align52 could not write into {}: {e}",
            home.folder.display()
        )
    };
    if !plan.files.is_empty() || !plan.settings.is_empty() {
        std::fs::create_dir_all(&home.folder).map_err(unwritten)?;
        let root =
            Dir::open_ambient_dir(&home.folder, cap_std::ambient_authority()).map_err(unwritten)?;
        let mut record = read_record(&root);
        for write in &plan.files {
            match place(&root, write, &mut record).map_err(unwritten)? {
                Placed::Written => {
                    brought.files.push(write.path.clone());
                    brought.written.push(write.path.clone());
                }
                Placed::Same => brought.files.push(write.path.clone()),
                Placed::Kept => brought.kept.push(write.path.clone()),
            }
        }
        merge_settings(&root, &plan.settings, &mut record, &mut brought).map_err(unwritten)?;
        record.schema = 1;
        let text = serde_json::to_string_pretty(&record).unwrap_or_default() + "\n";
        whole(&root, RECORD, text.as_bytes()).map_err(unwritten)?;
    }

    let have = Have::read(home);
    for step in &plan.steps {
        let there = have.has(step);
        let done = there
            || match run(step) {
                Ok(()) => true,
                Err(why) => {
                    let why = crate::secrets::redact(&why);
                    brought
                        .failed
                        .push(format!("Claude Code could not {}: {why}", step.what()));
                    false
                }
            };
        match step {
            Step::Plugin { id } if done => brought.plugins.push(id.clone()),
            Step::Server { name, .. } if done => {
                brought.servers.push(name.clone());
                if !there && plan.needs_key.contains(name) {
                    brought.needs_key.push(name.clone());
                }
            }
            _ => {}
        }
    }
    Ok(brought)
}

/// Whether `path` is one a plan may write: below the configuration folder,
/// with no `..`, root, drive or hidden part, no part that could be taken
/// for an option or is too long for a file name, and one of the files and
/// folders that are brought.
pub fn check_path(path: &str) -> Result<(), String> {
    let refused = || {
        Err(format!(
            "Align52 brings files only into Claude Code’s own folder, and “{}” is not one of them.",
            super::line(path, 120)
        ))
    };
    let parts: Vec<&str> = path.split('/').collect();
    let fine = |part: &&str| {
        !part.is_empty()
            && part.len() <= MAX_NAME
            && !part.starts_with(['.', '-'])
            && !part.contains(['\\', ':', '\0'])
            && !part.chars().any(char::is_control)
    };
    if path.len() > 1024 || parts.len() > MAX_DEPTH + 2 || !parts.iter().all(fine) {
        return refused();
    }
    let allowed = match parts.as_slice() {
        [file] => FILES.contains(file),
        [folder, ..] => FOLDERS.contains(folder),
        [] => false,
    };
    if allowed { Ok(()) } else { refused() }
}

/// How a file of the plan stands after applying.
enum Placed {
    Written,
    /// There as brought already.
    Same,
    /// The person's: there and not Align52's, changed there, or removed
    /// there, and kept so.
    Kept,
}

/// Writes one file of the plan below `root` unless the person's is there.
fn place(root: &Dir, write: &Write, record: &mut Record) -> io::Result<Placed> {
    let parts: Vec<&str> = write.path.split('/').collect();
    let (name, folders) = parts.split_last().expect("a checked path has a name");
    let mut dir = root.try_clone()?;
    for folder in folders {
        match dir.symlink_metadata(folder) {
            Ok(meta) if meta.is_dir() => {}
            // A file or a link of the person's stands where the folder goes.
            Ok(_) => return Ok(Placed::Kept),
            Err(e) if e.kind() == io::ErrorKind::NotFound => dir.create_dir(folder)?,
            Err(e) => return Err(e),
        }
        dir = dir.open_dir_nofollow(folder)?;
    }
    let new = sha(write.text.as_bytes());
    let there = match dir.symlink_metadata(name) {
        Ok(meta) if meta.is_file() => Some(sha(&dir.read(name)?)),
        Ok(_) => return Ok(Placed::Kept),
        Err(e) if e.kind() == io::ErrorKind::NotFound => None,
        Err(e) => return Err(e),
    };
    let recorded = record.files.get(&write.path).cloned();
    let placed = match (there, recorded) {
        (Some(there), _) if there == new => {
            record.files.insert(write.path.clone(), new);
            return Ok(Placed::Same);
        }
        (None, None) => Placed::Written,
        (Some(there), Some(ours)) if there == ours => Placed::Written,
        _ => return Ok(Placed::Kept),
    };
    whole(&dir, name, write.text.as_bytes())?;
    record.files.insert(write.path.clone(), new);
    Ok(placed)
}

/// Takes the plan's keys into `settings.json` one by one, each as a file
/// is taken: a key the person set, changed or removed there is kept.
fn merge_settings(
    root: &Dir,
    keys: &Map<String, Value>,
    record: &mut Record,
    brought: &mut Brought,
) -> io::Result<()> {
    if keys.is_empty() {
        return Ok(());
    }
    const FILE: &str = "settings.json";
    let mut settings = match root.symlink_metadata(FILE) {
        Ok(meta) if meta.is_file() => match serde_json::from_slice::<Value>(&root.read(FILE)?) {
            Ok(Value::Object(settings)) => settings,
            _ => {
                brought.kept.push(FILE.into());
                return Ok(());
            }
        },
        Ok(_) => {
            brought.kept.push(FILE.into());
            return Ok(());
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => Map::new(),
        Err(e) => return Err(e),
    };
    let mut changed = false;
    for (key, value) in keys {
        let new = sha(value.to_string().as_bytes());
        let there = settings.get(key).map(|v| sha(v.to_string().as_bytes()));
        let label = format!("{FILE}: {key}");
        let write = match (there, record.settings.get(key)) {
            (Some(there), _) if there == new => false,
            (None, None) => true,
            (Some(there), Some(ours)) if there == *ours => true,
            _ => {
                brought.kept.push(label);
                continue;
            }
        };
        if write {
            settings.insert(key.clone(), value.clone());
            brought.written.push(label);
            changed = true;
        }
        record.settings.insert(key.clone(), new);
    }
    if changed {
        let text = serde_json::to_string_pretty(&Value::Object(settings)).unwrap_or_default();
        whole(root, FILE, (text + "\n").as_bytes())?;
    }
    Ok(())
}

/// Writes `name` in `dir` whole or not at all: a new file beside it, then
/// renamed over it, which replaces a link rather than follows it.
fn whole(dir: &Dir, name: &str, bytes: &[u8]) -> io::Result<()> {
    use std::io::Write as _;
    let temporary = format!(".{name}.a52-{}.new", std::process::id());
    // A link left at the temporary name is taken away, not written
    // through, and the new file is made only if nothing is there.
    match dir.symlink_metadata(&temporary) {
        Ok(meta) if !meta.is_dir() => dir.remove_file(&temporary)?,
        _ => {}
    }
    let mut options = cap_std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    dir.open_with(&temporary, &options)?.write_all(bytes)?;
    dir.rename(&temporary, dir, name).inspect_err(|_| {
        // Only the file just made here is taken away again.
        let _ = dir.remove_file(&temporary);
    })
}

/// The record in `root`; an empty one when there is none or it cannot be
/// read, so that every file there counts as the person's.
fn read_record(root: &Dir) -> Record {
    let small = root
        .symlink_metadata(RECORD)
        .is_ok_and(|meta| meta.is_file() && meta.len() <= MAX_RECORD);
    let bytes = small.then(|| root.read(RECORD).ok()).flatten();
    (bytes.and_then(|bytes| serde_json::from_slice(&bytes).ok())).unwrap_or_default()
}

/// What Claude Code has there already, by name: what a step would add is
/// then not added again, and a server the person set up is kept.
struct Have {
    marketplaces: BTreeSet<String>,
    plugins: BTreeSet<String>,
    servers: BTreeSet<String>,
}

impl Have {
    fn read(home: &Home) -> Have {
        let names = |map: Option<&Map<String, Value>>| -> BTreeSet<String> {
            map.map(|m| m.keys().cloned().collect()).unwrap_or_default()
        };
        let known = object_inside(&home.folder, "plugins/known_marketplaces.json", None);
        let installed = object_inside(&home.folder, "plugins/installed_plugins.json", None);
        let global = servers_object(home, None);
        Have {
            marketplaces: names(Some(&known)),
            plugins: names(installed.get("plugins").and_then(Value::as_object)),
            servers: names(global.get("mcpServers").and_then(Value::as_object)),
        }
    }

    fn has(&self, step: &Step) -> bool {
        match step {
            Step::Marketplace { name, .. } => self.marketplaces.contains(name),
            Step::Plugin { id } => self.plugins.contains(id),
            Step::Server { name, .. } => self.servers.contains(name),
        }
    }
}

/// Takes `step` with Claude Code's program on the machine this core runs
/// on, as the person's command for it starts it.
fn run_claude(step: &Step) -> Result<(), String> {
    let claude = super::find("claude").ok_or("Claude Code is not part of this build")?;
    let start = super::started(claude)?;
    let args = step.args();
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    let (code, [out, err]) = super::checks::output_with_limit(&start, &args, STEP_LIMIT)?;
    if code == Some(0) {
        return Ok(());
    }
    let said = if err.trim().is_empty() { out } else { err };
    let last = said
        .lines()
        .rev()
        .find(|l| !l.trim().is_empty())
        .unwrap_or("");
    Err(match last {
        "" => format!("it ended with {code:?}"),
        last => super::line(last, 200),
    })
}

/// The server `name` as the inventory holds it: what starts it, and its
/// variables and headers by name.
fn server(name: &str, entry: &Value) -> Server {
    let text = |key: &str| entry.get(key).and_then(Value::as_str).map(str::to_owned);
    let keys = |key: &str| -> Vec<String> {
        let map = entry.get(key).and_then(Value::as_object);
        let mut names: Vec<String> = map.map(|m| m.keys().cloned().collect()).unwrap_or_default();
        names.sort();
        names
    };
    let args: Vec<String> = (entry.get("args").and_then(Value::as_array).into_iter())
        .flatten()
        .map(|arg| arg.as_str().map_or_else(|| arg.to_string(), str::to_owned))
        .collect();
    let url = text("url");
    let kind = if url.is_some() { "http" } else { "stdio" };
    let transport = text("type").unwrap_or_else(|| kind.to_owned());
    let command = text("command");
    let spoken = [command.clone(), url.clone()].into_iter().flatten();
    let keyed = spoken.chain(args.iter().cloned()).any(|t| holds_key(&t))
        || url.as_deref().is_some_and(with_user);
    let definition = match keyed {
        true => Definition::default(),
        false => Definition {
            transport,
            command,
            args,
            url,
        },
    };
    Server {
        name: name.to_owned(),
        definition,
        env: keys("env"),
        headers: keys("headers"),
        holds_key: keyed,
    }
}

/// Whether the address `url` names a user, and so may hold a password.
fn with_user(url: &str) -> bool {
    let rest = url.split_once("://").map_or(url, |(_, rest)| rest);
    rest.split('/')
        .next()
        .is_some_and(|host| host.contains('@'))
}

/// What `folder/path` is, as the bring may take it: a link is followed only
/// when what it fully resolves to lies inside the agent's own folder, and a
/// link to a folder that holds it (a loop) is not followed at all. `None`
/// for what is neither a file nor a folder; `Err` for a link that leads
/// outside, which is left out and named.
fn inside(folder: &Path, path: &str) -> Result<Option<std::fs::Metadata>, ()> {
    let full = folder.join(path);
    let Ok(own) = std::fs::symlink_metadata(&full) else {
        return Ok(None);
    };
    let (Ok(root), Ok(target)) = (folder.canonicalize(), full.canonicalize()) else {
        return Err(());
    };
    if !target.starts_with(&root) {
        return Err(());
    }
    if own.file_type().is_symlink() {
        let parent = full.parent().and_then(|p| p.canonicalize().ok());
        if parent.is_some_and(|parent| parent.starts_with(&target)) {
            return Ok(None);
        }
    }
    Ok(std::fs::metadata(&full).ok())
}

/// Reads a JSON object file inside `folder`, applying the same symlink containment as [`inside`].
fn object_inside(
    folder: &Path,
    rel: &str,
    outside: Option<&mut Vec<String>>,
) -> Map<String, Value> {
    match inside(folder, rel) {
        Ok(Some(meta)) if meta.is_file() => object(&folder.join(rel)),
        Err(()) => {
            if let Some(out) = outside {
                out.push(rel.to_owned());
            }
            Map::new()
        }
        _ => Map::new(),
    }
}

/// Reads `home.servers` (`~/.claude.json` or `<CLAUDE_CONFIG_DIR>/.claude.json`), refusing any
/// symlink that leads outside `home.folder`.
fn servers_object(home: &Home, outside: Option<&mut Vec<String>>) -> Map<String, Value> {
    let Ok(own) = std::fs::symlink_metadata(&home.servers) else {
        return Map::new();
    };
    if own.file_type().is_symlink() {
        let contained = home
            .folder
            .canonicalize()
            .ok()
            .zip(home.servers.canonicalize().ok())
            .is_some_and(|(root, target)| target.starts_with(&root));
        if !contained {
            if let Some(out) = outside {
                out.push(".claude.json".into());
            }
            return Map::new();
        }
        if !std::fs::metadata(&home.servers).is_ok_and(|m| m.is_file()) {
            return Map::new();
        }
    } else if !own.is_file() {
        return Map::new();
    }
    object(&home.servers)
}

fn is_bypass_permissions(word: &str) -> bool {
    word.eq_ignore_ascii_case("bypasspermissions")
        || word.eq_ignore_ascii_case("bypass_permissions")
}

/// Removes any `bypassPermissions` setting from `settings.json`'s `permissions` value.
fn strip_bypass_permissions(value: &Value) -> (Option<Value>, bool) {
    match value {
        Value::String(s) if is_bypass_permissions(s) => (None, true),
        Value::Array(items) => {
            let mut stripped = false;
            let mut out = Vec::with_capacity(items.len());
            for item in items {
                let (clean, cut) = strip_bypass_permissions(item);
                stripped |= cut;
                if let Some(v) = clean {
                    out.push(v);
                }
            }
            (Some(Value::Array(out)), stripped)
        }
        Value::Object(map) => {
            let mut stripped = false;
            let mut out = Map::new();
            for (k, v) in map {
                if is_bypass_permissions(k) {
                    stripped = true;
                    continue;
                }
                let (clean, cut) = strip_bypass_permissions(v);
                stripped |= cut;
                if let Some(v) = clean {
                    out.insert(k.clone(), v);
                }
            }
            if stripped && out.is_empty() {
                (None, true)
            } else {
                (Some(Value::Object(out)), stripped)
            }
        }
        other => (Some(other.clone()), false),
    }
}

fn has_bypass_permissions(value: &Value) -> bool {
    strip_bypass_permissions(value).1
}

/// Adds the files below `folder/rel` to `paths`, by their paths with `/`,
/// in order, skipping hidden names (a skill's `.git` among them). A link
/// that leads outside the agent's folder goes to `outside` instead.
fn walk(
    folder: &Path,
    rel: &str,
    depth: usize,
    paths: &mut Vec<String>,
    outside: &mut Vec<String>,
) {
    if depth > MAX_DEPTH || paths.len() >= MAX_FILES {
        return;
    }
    match inside(folder, rel) {
        Ok(Some(meta)) if meta.is_dir() => {}
        Err(()) => return outside.push(rel.to_owned()),
        _ => return,
    }
    let Ok(entries) = std::fs::read_dir(folder.join(rel)) else {
        return;
    };
    let mut names: Vec<String> = entries
        .filter_map(|entry| entry.ok()?.file_name().into_string().ok())
        .filter(|name| !name.starts_with('.'))
        .collect();
    names.sort();
    for name in names {
        let path = format!("{rel}/{name}");
        match inside(folder, &path) {
            Ok(Some(meta)) if meta.is_dir() => walk(folder, &path, depth + 1, paths, outside),
            Ok(Some(meta)) if meta.is_file() && paths.len() < MAX_FILES => paths.push(path),
            Err(()) => outside.push(path),
            _ => {}
        }
    }
}

/// A JSON file's object, or an empty one when it is not there or not one.
fn object(file: &Path) -> Map<String, Value> {
    let read = std::fs::read(file).ok();
    match read.and_then(|bytes| serde_json::from_slice(&bytes).ok()) {
        Some(Value::Object(map)) => map,
        _ => Map::new(),
    }
}

/// Whether `text` holds what looks like a key, including secrets embedded in URL paths or short
/// query parameter values.
fn holds_key(text: &str) -> bool {
    if crate::secrets::redact(text) != text {
        return true;
    }
    text.split_whitespace().any(|word| {
        let bare = word.trim_matches(|c: char| "\"'`()[]{}<>,;.!?".contains(c));
        bare.contains("://") && url_holds_key(bare)
    })
}

fn is_uuid_segment(seg: &str) -> bool {
    let parts: Vec<&str> = seg.split('-').collect();
    parts.len() == 5
        && [8, 4, 4, 4, 12]
            .iter()
            .zip(&parts)
            .all(|(&len, part)| part.len() == len && part.bytes().all(|b| b.is_ascii_hexdigit()))
}

fn looks_like_path_secret(seg: &str) -> bool {
    if seg.is_empty() {
        return false;
    }
    if crate::secrets::redact(seg) != seg || is_uuid_segment(seg) {
        return true;
    }
    let has_digit = seg.bytes().any(|b| b.is_ascii_digit());
    let has_upper = seg.bytes().any(|b| b.is_ascii_uppercase());
    let has_lower = seg.bytes().any(|b| b.is_ascii_lowercase());
    let has_alpha = has_upper || has_lower;
    if seg.len() >= 16 && has_digit && has_alpha && seg.bytes().all(|b| b.is_ascii_hexdigit()) {
        return true;
    }
    let token_chars = seg
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b"_-~".contains(&b));
    token_chars
        && has_digit
        && has_alpha
        && ((has_upper && has_lower && seg.len() >= 16) || seg.len() >= 20)
}

fn is_plain_date_or_version(value: &str) -> bool {
    // e.g. 2026-12-15 or v1.2.3
    if value.len() == 10 {
        let b = value.as_bytes();
        if b[4] == b'-'
            && b[7] == b'-'
            && b[..4].iter().all(u8::is_ascii_digit)
            && b[5..7].iter().all(u8::is_ascii_digit)
            && b[8..].iter().all(u8::is_ascii_digit)
        {
            return true;
        }
    }
    if let Some(rest) = value.strip_prefix('v') {
        return !rest.is_empty() && rest.bytes().all(|b| b.is_ascii_digit() || b == b'.');
    }
    false
}

fn looks_like_query_value_secret(value: &str) -> bool {
    if value.is_empty() {
        return false;
    }
    if looks_like_path_secret(value) {
        return true;
    }
    if value.len() < 8 || is_plain_date_or_version(value) {
        return false;
    }
    let has_digit = value.bytes().any(|b| b.is_ascii_digit());
    let has_alpha = value.bytes().any(|b| b.is_ascii_alphabetic());
    let url_token = value
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b"._~+/=-".contains(&b));
    url_token && has_digit && has_alpha
}

fn url_holds_key(url: &str) -> bool {
    if with_user(url) {
        return true;
    }
    let Some((_, rest)) = url.split_once("://") else {
        return false;
    };
    let tail_start = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let tail = &rest[tail_start..];
    let (before_frag, fragment) = match tail.split_once('#') {
        Some((b, f)) => (b, Some(f)),
        None => (tail, None),
    };
    let (path, query) = match before_frag.split_once('?') {
        Some((p, q)) => (p, Some(q)),
        None => (before_frag, None),
    };
    if path
        .split('/')
        .filter(|s| !s.is_empty())
        .any(looks_like_path_secret)
    {
        return true;
    }
    if let Some(query) = query {
        const SENSITIVE_SUB: &[&str] = &[
            "key", "token", "secret", "pass", "pwd", "sig", "auth", "code",
        ];
        const SENSITIVE_EXACT: &[&str] = &[
            "t", "k", "s", "api", "jwt", "pat", "bearer", "session", "cred",
        ];
        for pair in query.split('&').filter(|p| !p.is_empty()) {
            match pair.split_once('=') {
                Some((name, value)) if !value.is_empty() => {
                    let lower = name.to_ascii_lowercase();
                    if SENSITIVE_SUB.iter().any(|n| lower.contains(n))
                        || SENSITIVE_EXACT.contains(&lower.as_str())
                        || looks_like_query_value_secret(value)
                    {
                        return true;
                    }
                }
                None if looks_like_query_value_secret(pair) => return true,
                _ => {}
            }
        }
    }
    fragment.is_some_and(looks_like_query_value_secret)
}

/// A name Claude Code's commands take: letters, digits, `.`, `_` and `-`,
/// not first a `-`, which could be taken for an option.
fn named(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 128
        && !name.starts_with(['-', '.'])
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "._-".contains(c))
}

/// A marketplace's source that travels: `owner/repository`, or an `https`
/// address with no user or key in it.
fn sourced(source: &str) -> bool {
    if let Some(rest) = source.strip_prefix("https://") {
        let host = rest.split('/').next().unwrap_or("");
        return !host.is_empty()
            && !host.contains('@')
            && !source.chars().any(|c| c.is_whitespace() || c.is_control())
            && !holds_key(source);
    }
    match source.split_once('/') {
        Some((owner, repo)) => named(owner) && named(repo),
        None => false,
    }
}

/// A server's definition Align52 sets up: a known kind, started by a
/// command or reached at an address, nothing in it a control character.
fn defined(definition: &Definition) -> bool {
    let mut words = (definition.command.iter())
        .chain(definition.url.iter())
        .chain(definition.args.iter());
    let plain = !words.any(|word| word.chars().any(char::is_control));
    let url = definition.url.as_deref();
    let address = url.is_some_and(|u| {
        u.strip_prefix("https://").is_some_and(|rest| {
            let host = rest.split('/').next().unwrap_or("");
            !host.is_empty() && !host.contains('@') && !u.chars().any(char::is_whitespace)
        })
    });
    plain
        && match definition.transport.as_str() {
            "stdio" => definition.command.as_deref().is_some_and(|c| !c.is_empty()),
            "http" | "sse" => address,
            _ => false,
        }
}

fn too_large(path: &str) -> String {
    format!(
        "{path} is larger than {} KiB, so it is not brought.",
        MAX_FILE >> 10
    )
}

/// The SHA-256 of `bytes`, in hexadecimal.
fn sha(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Made-up secrets, each of which must be nowhere in an inventory or a
    /// plan.
    const SECRETS: &[&str] = &[
        "FAKE-OAUTH-SECRET-a52",
        "FAKE-ENV-SECRET-a52",
        "FAKE-MCP-SECRET-a52",
        "FAKE-SETTINGS-SECRET-a52",
        "sk-FAKEARGSECRETa52a52a52a52",
        "fake-person@example.invalid",
        "FAKE-USER-ID-a52",
        "FAKE-MACHINE-ID-a52",
        "FAKE-HISTORY-a52",
        "/srv/fake-trusted-project",
        "FAKE-PEM-SECRET-a52",
    ];

    fn put(root: &Path, rel: &str, text: &str) {
        let file = root.join(rel);
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(file, text).unwrap();
    }

    fn read(root: &Path, rel: &str) -> String {
        std::fs::read_to_string(root.join(rel)).unwrap()
    }

    /// A made-up Claude Code setup in a home of its own, with a secret in
    /// every place one lies on a real machine.
    fn source() -> (tempfile::TempDir, Home) {
        let dir = tempfile::tempdir().unwrap();
        let home = Home::under(dir.path());
        let c = &home.folder;
        put(c, "CLAUDE.md", "# My instructions\nUse plain words.\n");
        put(c, "keybindings.json", "{\"bindings\":[]}\n");
        put(
            c,
            "skills/poc-greeter/SKILL.md",
            "---\nname: poc-greeter\n---\nGreet.\n",
        );
        put(
            c,
            "skills/poc-greeter/.git/config",
            "[remote] url = https://FAKE-OAUTH-SECRET-a52@x\n",
        );
        put(
            c,
            "skills/table-tool/SKILL.md",
            "---\nname: table-tool\n---\nTables.\n",
        );
        put(
            c,
            "agents/poc-reviewer.md",
            "---\nname: poc-reviewer\n---\nReview.\n",
        );
        put(c, "commands/poc-status.md", "Say the status.\n");
        put(
            c,
            "skills/keys/id_fake",
            "-----BEGIN OPENSSH PRIVATE KEY-----\nFAKE-PEM-SECRET-a52\n-----END OPENSSH PRIVATE KEY-----\n",
        );
        put(
            c,
            ".credentials.json",
            r#"{"claudeAiOauth":{"accessToken":"FAKE-OAUTH-SECRET-a52"}}"#,
        );
        put(c, "history.jsonl", "{\"display\":\"FAKE-HISTORY-a52\"}\n");
        put(
            c,
            "settings.json",
            r#"{"model":"opus","permissions":{"allow":["Bash(npm test)"]},
                "env":{"ANTHROPIC_API_KEY":"FAKE-SETTINGS-SECRET-a52","A52_POC_FLAG":"1"},
                "enabledPlugins":{"review-checklist@team-tools":true,"table-to-csv@team-tools":true,
                                  "mine@local-dev":true,"off@team-tools":false}}"#,
        );
        put(
            c,
            "plugins/known_marketplaces.json",
            r#"{"team-tools":{"source":{"source":"github","repo":"example/team-tools"},"installLocation":"/x"},
                "local-dev":{"source":{"source":"directory","path":"/home/me/dev"}}}"#,
        );
        put(
            c,
            "plugins/installed_plugins.json",
            r#"{"version":2,"plugins":{
                "review-checklist@team-tools":[{"scope":"user","version":"1.0.0"}],
                "table-to-csv@team-tools":[{"scope":"user"}],
                "off@team-tools":[{"scope":"user"}],
                "proj-only@team-tools":[{"scope":"project","projectPath":"/srv/p"}],
                "mine@local-dev":[{"scope":"user"}]}}"#,
        );
        std::fs::write(
            &home.servers,
            r#"{"userID":"FAKE-USER-ID-a52","machineID":"FAKE-MACHINE-ID-a52",
                "oauthAccount":{"emailAddress":"fake-person@example.invalid"},
                "projects":{"/srv/fake-trusted-project":{"hasTrustDialogAccepted":true,
                    "mcpServers":{"proj-server":{"command":"FAKE-HISTORY-a52"}}}},
                "mcpServers":{
                  "poc-echo":{"type":"stdio","command":"cat","args":[],"env":{"POC_TOKEN":"FAKE-ENV-SECRET-a52"}},
                  "poc-http":{"type":"http","url":"https://mcp.poc.invalid/mcp",
                              "headers":{"Authorization":"Bearer FAKE-MCP-SECRET-a52"}},
                  "poc-plain":{"command":"npx","args":["-y","poc-server"]},
                  "poc-argkey":{"command":"poc","args":["--key","sk-FAKEARGSECRETa52a52a52a52"]}}}"#,
        )
        .unwrap();
        (dir, home)
    }

    /// A runner that takes every step and notes it.
    fn noted(steps: &mut Vec<Step>) -> impl FnMut(&Step) -> Result<(), String> + '_ {
        move |step: &Step| {
            steps.push(step.clone());
            Ok(())
        }
    }

    #[test]
    fn the_inventory_and_the_plan_leave_every_secret_out() {
        let (_dir, home) = source();
        let inventory = inventory_of(&home);
        let plan = plan_from(&home, &inventory);
        let mut said =
            serde_json::to_string(&inventory).unwrap() + &serde_json::to_string(&plan).unwrap();
        // As the call carries it, part by part.
        for (part, plan) in plan.clone().parts(PART_LIMIT).into_iter().enumerate() {
            let page = PlanPage {
                plan,
                part: part as u32,
                parts: 1,
            };
            said += &serde_json::to_string(&page).unwrap();
        }
        for secret in SECRETS {
            assert!(!said.contains(secret), "{secret} is in what was made");
        }
        let files: Vec<&str> = inventory.files.keys().map(String::as_str).collect();
        assert_eq!(
            files,
            [
                "CLAUDE.md",
                "agents/poc-reviewer.md",
                "commands/poc-status.md",
                "keybindings.json",
                "skills/keys/id_fake",
                "skills/poc-greeter/SKILL.md",
                "skills/table-tool/SKILL.md",
            ]
        );
        assert_eq!(inventory.env_names, ["A52_POC_FLAG", "ANTHROPIC_API_KEY"]);
        assert!(!inventory.settings.contains_key("env"));
        assert!(inventory.settings.contains_key("model"));
        let echo = inventory
            .servers
            .iter()
            .find(|s| s.name == "poc-echo")
            .unwrap();
        assert_eq!(echo.env, ["POC_TOKEN"]);
        assert!(echo.needs_key());
        let names: Vec<&str> = inventory.servers.iter().map(|s| s.name.as_str()).collect();
        assert_eq!(names, ["poc-argkey", "poc-echo", "poc-http", "poc-plain"]);
        let plugins: Vec<&str> = inventory.plugins.iter().map(|p| p.id.as_str()).collect();
        assert!(!plugins.contains(&"proj-only@team-tools"));

        assert_eq!(plan.needs_key, ["poc-echo", "poc-http"]);
        assert_eq!(
            plan.steps
                .iter()
                .map(Step::args)
                .map(|a| a.join(" "))
                .collect::<Vec<_>>(),
            [
                "plugin marketplace add example/team-tools",
                "plugin install review-checklist@team-tools --scope user",
                "plugin install table-to-csv@team-tools --scope user",
                r#"mcp add-json --scope user poc-echo {"type":"stdio","command":"cat"}"#,
                r#"mcp add-json --scope user poc-http {"type":"http","url":"https://mcp.poc.invalid/mcp"}"#,
                r#"mcp add-json --scope user poc-plain {"type":"stdio","command":"npx","args":["-y","poc-server"]}"#,
            ]
        );
        assert_eq!(
            plan.settings.keys().collect::<Vec<_>>(),
            ["model", "permissions"]
        );
        let left = plan.left.join("\n");
        assert!(
            left.contains("The MCP server poc-argkey has a key"),
            "{left}"
        );
        assert!(left.contains("The marketplace local-dev"), "{left}");
        assert!(left.contains("The plugin mine@local-dev"), "{left}");
        assert!(left.contains("variables of settings.json stay"), "{left}");
        assert!(
            left.contains("skills/keys/id_fake holds a private key"),
            "{left}"
        );
        assert!(!plan.files.iter().any(|f| f.path.starts_with("skills/keys")));
    }

    #[test]
    fn paths_that_would_leave_the_folder_are_refused() {
        for bad in [
            "",
            "../x",
            "/etc/passwd",
            "skills/../../x",
            "skills/./x",
            "C:/x",
            "skills\\..\\x",
            "skills/a\\b",
            ".credentials.json",
            "settings.json",
            ".a52-manifest.json",
            "skills/.git/config",
            "projects/x.jsonl",
            "skills//x",
            "skills/x/",
        ] {
            assert!(check_path(bad).is_err(), "{bad} was let through");
        }
        for good in [
            "CLAUDE.md",
            "keybindings.json",
            "skills/a/SKILL.md",
            "agents/r.md",
            "commands/s.md",
        ] {
            assert!(check_path(good).is_ok(), "{good} was refused");
        }

        let dir = tempfile::tempdir().unwrap();
        let home = Home::under(&dir.path().join("env"));
        let plan = Plan {
            files: vec![
                Write {
                    path: "CLAUDE.md".into(),
                    text: "fine\n".into(),
                },
                Write {
                    path: "../outside.md".into(),
                    text: "no\n".into(),
                },
            ],
            ..Plan::default()
        };
        let mut ran = Vec::new();
        let refused = apply(&home, &plan, false, &mut noted(&mut ran)).unwrap_err();
        assert!(refused.contains("../outside.md"), "{refused}");
        assert!(
            !home.folder.exists(),
            "something was written before the check"
        );
        assert!(!dir.path().join("env/outside.md").exists());
    }

    #[test]
    fn a_file_that_holds_a_key_is_left_out_and_named() {
        let dir = tempfile::tempdir().unwrap();
        let home = Home::under(dir.path());
        put(
            &home.folder,
            "commands/deploy.md",
            "Deploy with --token sk-FAKEARGSECRETa52a52a52a52\n",
        );
        put(&home.folder, "commands/plain.md", "Say hello.\n");
        let plan = plan_from(&home, &inventory_of(&home));
        let brought: Vec<&str> = plan.files.iter().map(|f| f.path.as_str()).collect();
        assert_eq!(brought, ["commands/plain.md"]);
        assert_eq!(
            plan.left,
            ["commands/deploy.md holds a key, so it is not brought."]
        );
    }

    #[cfg(unix)]
    #[test]
    fn a_link_is_followed_only_inside_the_agents_folder_and_one_outside_is_named() {
        use std::os::unix::fs::symlink;
        let dir = tempfile::tempdir().unwrap();
        let outside = dir.path().join("dotfiles");
        put(&outside, "skills/theirs/SKILL.md", "theirs\n");
        put(&outside, "CLAUDE.md", "mine elsewhere\n");
        let home = Home::under(&dir.path().join("home"));
        put(&home.folder, "skills/own/SKILL.md", "own\n");
        symlink(
            outside.join("skills/theirs"),
            home.folder.join("skills/linked"),
        )
        .unwrap();
        symlink(outside.join("CLAUDE.md"), home.folder.join("CLAUDE.md")).unwrap();
        // Inside the folder a link is followed; one to a folder that holds it ends there.
        symlink(
            home.folder.join("skills/own"),
            home.folder.join("skills/again"),
        )
        .unwrap();
        symlink(
            home.folder.join("skills"),
            home.folder.join("skills/own/loop"),
        )
        .unwrap();
        let inventory = inventory_of(&home);
        let files: Vec<&str> = inventory.files.keys().map(String::as_str).collect();
        assert_eq!(files, ["skills/again/SKILL.md", "skills/own/SKILL.md"]);
        assert_eq!(inventory.outside, ["CLAUDE.md", "skills/linked"]);
        let plan = plan_from(&home, &inventory);
        assert!(
            plan.files
                .iter()
                .all(|f| !f.text.contains("theirs") && !f.text.contains("elsewhere"))
        );
        assert_eq!(
            plan.left,
            [
                "CLAUDE.md is a link that leads outside Claude Code’s folder, so it is not brought.",
                "skills/linked is a link that leads outside Claude Code’s folder, so it is not brought."
            ]
        );
    }

    #[cfg(unix)]
    #[test]
    fn a_link_there_is_never_written_through() {
        let dir = tempfile::tempdir().unwrap();
        let outside = dir.path().join("outside");
        std::fs::create_dir_all(&outside).unwrap();
        let home = Home::under(&dir.path().join("env"));
        std::fs::create_dir_all(&home.folder).unwrap();
        std::os::unix::fs::symlink(&outside, home.folder.join("skills")).unwrap();
        std::os::unix::fs::symlink(outside.join("c.md"), home.folder.join("CLAUDE.md")).unwrap();
        let plan = Plan {
            files: vec![
                Write {
                    path: "skills/a/SKILL.md".into(),
                    text: "x\n".into(),
                },
                Write {
                    path: "CLAUDE.md".into(),
                    text: "x\n".into(),
                },
            ],
            ..Plan::default()
        };
        let brought = apply(&home, &plan, false, &mut |_| Ok(())).unwrap();
        assert_eq!(brought.kept, ["skills/a/SKILL.md", "CLAUDE.md"]);
        assert_eq!(std::fs::read_dir(&outside).unwrap().count(), 0);
    }

    #[test]
    fn a_file_of_the_persons_is_kept_and_nothing_is_deleted() {
        let (_src, here) = source();
        let plan = plan_from(&here, &inventory_of(&here));
        let dir = tempfile::tempdir().unwrap();
        let there = Home::under(dir.path());
        let c = &there.folder;
        put(c, "keybindings.json", "{\"bindings\":[\"mine\"]}\n");
        put(c, "agents/their-own.md", "theirs\n");
        put(
            c,
            "settings.json",
            "{\"model\":\"sonnet\",\"theme\":\"dark\"}",
        );

        let mut ran = Vec::new();
        let brought = apply(&there, &plan, false, &mut noted(&mut ran)).unwrap();
        assert_eq!(read(c, "keybindings.json"), "{\"bindings\":[\"mine\"]}\n");
        assert_eq!(read(c, "agents/their-own.md"), "theirs\n");
        assert_eq!(read(c, "CLAUDE.md"), read(&here.folder, "CLAUDE.md"));
        assert!(brought.kept.contains(&"keybindings.json".to_owned()));
        assert!(brought.kept.contains(&"settings.json: model".to_owned()));
        let settings: Value = serde_json::from_str(&read(c, "settings.json")).unwrap();
        assert_eq!(settings["model"], "sonnet");
        assert_eq!(settings["theme"], "dark");
        assert_eq!(settings["permissions"]["allow"][0], "Bash(npm test)");
        assert!(settings.get("env").is_none());
        assert_eq!(ran.len(), plan.steps.len());

        assert_eq!(
            brought.lines(),
            [
                ("Instructions", "1 file".to_owned()),
                ("Skills", "2".to_owned()),
                ("Subagents", "1".to_owned()),
                ("Commands", "1".to_owned()),
                ("Plugins", "2".to_owned()),
                ("MCP servers", "3".to_owned()),
            ]
        );
        assert_eq!(
            brought.needs_key_line("build-box").as_deref(),
            Some("2 MCP servers need their keys on build-box.")
        );
    }

    #[test]
    fn the_record_lets_a_second_bring_update_its_own_files() {
        let (_src, here) = source();
        let dir = tempfile::tempdir().unwrap();
        let there = Home::under(dir.path());
        let c = &there.folder;
        let first = plan_from(&here, &inventory_of(&here));
        let brought = apply(&there, &first, false, &mut |_| Ok(())).unwrap();
        assert!(brought.written.contains(&"CLAUDE.md".to_owned()));
        let record: Record = serde_json::from_str(&read(c, RECORD)).unwrap();
        assert_eq!(
            record.files["CLAUDE.md"],
            sha(read(c, "CLAUDE.md").as_bytes())
        );
        assert!(record.settings.contains_key("model"));

        // Changed here; changed there; on both sides; removed there.
        put(&here.folder, "CLAUDE.md", "# Newer instructions\n");
        put(&here.folder, "skills/poc-greeter/SKILL.md", "newer skill\n");
        put(&here.folder, "agents/poc-reviewer.md", "newer reviewer\n");
        put(c, "agents/poc-reviewer.md", "their reviewer\n");
        put(c, "commands/poc-status.md", "their status\n");
        std::fs::remove_file(c.join("skills/table-tool/SKILL.md")).unwrap();
        put(
            &here.folder,
            "settings.json",
            r#"{"model":"haiku","permissions":{"allow":[]}}"#,
        );

        let second = plan_from(&here, &inventory_of(&here));
        let mut ran = Vec::new();
        let brought = apply(&there, &second, false, &mut noted(&mut ran)).unwrap();
        assert_eq!(read(c, "CLAUDE.md"), "# Newer instructions\n");
        assert_eq!(read(c, "skills/poc-greeter/SKILL.md"), "newer skill\n");
        assert_eq!(read(c, "agents/poc-reviewer.md"), "their reviewer\n");
        assert_eq!(read(c, "commands/poc-status.md"), "their status\n");
        assert!(!c.join("skills/table-tool/SKILL.md").exists());
        for kept in [
            "agents/poc-reviewer.md",
            "commands/poc-status.md",
            "skills/table-tool/SKILL.md",
        ] {
            assert!(
                brought.kept.contains(&kept.to_owned()),
                "{kept} was not kept"
            );
        }
        let settings: Value = serde_json::from_str(&read(c, "settings.json")).unwrap();
        assert_eq!(settings["model"], "haiku");
        let record: Record = serde_json::from_str(&read(c, RECORD)).unwrap();
        assert_eq!(record.files["CLAUDE.md"], sha(b"# Newer instructions\n"));
    }

    #[test]
    fn steps_already_there_are_not_taken_again() {
        let (_src, here) = source();
        let plan = plan_from(&here, &inventory_of(&here));
        let dir = tempfile::tempdir().unwrap();
        let there = Home::under(dir.path());
        put(
            &there.folder,
            "plugins/known_marketplaces.json",
            r#"{"team-tools":{"source":{"source":"github","repo":"example/team-tools"}}}"#,
        );
        std::fs::write(
            &there.servers,
            r#"{"mcpServers":{"poc-echo":{"command":"theirs"}}}"#,
        )
        .unwrap();
        let mut ran = Vec::new();
        let brought = apply(&there, &plan, false, &mut |step: &Step| {
            ran.push(step.clone());
            match step {
                Step::Plugin { id } if id.starts_with("table") => Err("no network".into()),
                _ => Ok(()),
            }
        })
        .unwrap();
        assert!(!ran.iter().any(|s| matches!(s, Step::Marketplace { .. })));
        assert!(
            !ran.iter()
                .any(|s| matches!(s, Step::Server { name, .. } if name == "poc-echo"))
        );
        assert_eq!(brought.plugins, ["review-checklist@team-tools"]);
        assert_eq!(
            brought.failed,
            ["Claude Code could not install the plugin table-to-csv@team-tools: no network"]
        );
        assert_eq!(brought.needs_key, ["poc-http"]);
        assert_eq!(
            brought.needs_key_line("build-box").as_deref(),
            Some("One MCP server needs its key on build-box.")
        );
    }

    #[test]
    fn a_step_that_could_be_taken_for_an_option_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let there = Home::under(dir.path());
        let server = |transport: &str, command: Option<&str>| Step::Server {
            name: "poc".into(),
            definition: Definition {
                transport: transport.into(),
                command: command.map(str::to_owned),
                ..Definition::default()
            },
        };
        for step in [
            Step::Marketplace {
                name: "m".into(),
                source: "--help".into(),
            },
            Step::Marketplace {
                name: "m".into(),
                source: "https://user:pw@example.invalid/m.git".into(),
            },
            Step::Plugin { id: "-x@m".into() },
            Step::Plugin {
                id: "no-market".into(),
            },
            server("stdio", None),
            server("ws", Some("cat")),
        ] {
            let plan = Plan {
                files: vec![Write {
                    path: "CLAUDE.md".into(),
                    text: "x\n".into(),
                }],
                steps: vec![step.clone()],
                ..Plan::default()
            };
            let mut ran = Vec::new();
            assert!(
                apply(&there, &plan, false, &mut noted(&mut ran)).is_err(),
                "{step:?}"
            );
            assert!(ran.is_empty() && !there.folder.exists());
        }
    }

    #[test]
    fn applying_refuses_when_other_people_use_the_environment() {
        let (_src, here) = source();
        let plan = plan_from(&here, &inventory_of(&here));
        let dir = tempfile::tempdir().unwrap();
        let there = Home::under(dir.path());
        let mut ran = Vec::new();
        let refused = apply(&there, &plan, true, &mut noted(&mut ran)).unwrap_err();
        assert_eq!(refused, SHARED);
        assert!(ran.is_empty());
        assert!(!there.folder.exists());
    }

    /// A plan of one file at `path` with the text `x`.
    fn one(path: &str) -> Plan {
        Plan {
            files: vec![Write {
                path: path.into(),
                text: "x\n".into(),
            }],
            ..Plan::default()
        }
    }

    #[test]
    fn every_way_out_of_the_folder_by_its_path_is_refused() {
        let long = format!("skills/{}/SKILL.md", "a".repeat(MAX_NAME + 1));
        for bad in [
            "skills/..",
            "skills/a/..",
            "skills/a/../../../etc/passwd",
            "//etc/passwd",
            "\\\\server\\share\\x",
            "/root/.ssh/authorized_keys",
            "skills/-rf",
            "commands/--help.md",
            "skills/a/.hidden",
            "agents/.ssh/x",
            ".claude.json",
            long.as_str(),
            "CLAUDE.md/x",
            "keybindings.json/x",
            "skills/a/b/c/d/e/f/g/h/i/j/k.md",
            "skills/a\u{0}b",
            "skills/a\nb",
        ] {
            assert!(check_path(bad).is_err(), "{bad:?} was let through");
            let dir = tempfile::tempdir().unwrap();
            let there = Home::under(&dir.path().join("env"));
            assert!(apply(&there, &one(bad), false, &mut |_| Ok(())).is_err());
            assert!(!dir.path().join("env").exists(), "{bad:?} wrote");
        }
        let fine = format!("skills/{}/SKILL.md", "a".repeat(MAX_NAME));
        assert!(check_path(&fine).is_ok());
    }

    #[test]
    fn a_path_through_a_file_of_the_persons_is_kept() {
        let dir = tempfile::tempdir().unwrap();
        let there = Home::under(dir.path());
        put(&there.folder, "skills/a", "theirs\n");
        let brought = apply(&there, &one("skills/a/SKILL.md"), false, &mut |_| Ok(())).unwrap();
        assert_eq!(brought.kept, ["skills/a/SKILL.md"]);
        assert_eq!(read(&there.folder, "skills/a"), "theirs\n");
    }

    #[test]
    fn a_step_is_only_ever_one_of_claude_codes_three() {
        // Another kind, or another program, does not even read as a step.
        for bad in [
            r#"{"kind":"run","command":"sh","args":["-c","id"]}"#,
            r#"{"kind":"plugin","id":"a@m","program":"sh"}"#,
            r#"{"kind":"marketplace","name":"m","source":"o/r","command":"sh"}"#,
            r#"{"kind":"server","name":"s","definition":{"type":"stdio","command":"x"},"program":"sh"}"#,
        ] {
            assert!(serde_json::from_str::<Step>(bad).is_err(), "{bad} was read");
        }
        let plan = r#"{"files":[],"settings":{},"steps":[],"needs_key":[],"left":[],"run":"sh"}"#;
        assert!(serde_json::from_str::<Plan>(plan).is_err());
        // What each of the three runs is Claude Code's own sub-command, and
        // a name never reaches it as an option.
        let steps = [
            Step::Marketplace {
                name: "m".into(),
                source: "o/r".into(),
            },
            Step::Plugin { id: "p@m".into() },
            Step::Server {
                name: "s".into(),
                definition: Definition {
                    transport: "stdio".into(),
                    command: Some("x".into()),
                    ..Definition::default()
                },
            },
        ];
        let heads: Vec<String> = steps.iter().map(|s| s.args()[..2].join(" ")).collect();
        assert_eq!(
            heads,
            ["plugin marketplace", "plugin install", "mcp add-json"]
        );
        for step in [
            Step::Plugin {
                id: "p@m --scope project".into(),
            },
            Step::Plugin { id: "p@-m".into() },
            Step::Plugin { id: "p@m@n".into() },
            Step::Marketplace {
                name: "--global".into(),
                source: "o/r".into(),
            },
            Step::Marketplace {
                name: "m".into(),
                source: "../r".into(),
            },
            Step::Marketplace {
                name: "m".into(),
                source: "file:///etc".into(),
            },
            Step::Server {
                name: "-s".into(),
                definition: Definition {
                    transport: "stdio".into(),
                    command: Some("x".into()),
                    ..Definition::default()
                },
            },
        ] {
            assert!(check_step(&step).is_err(), "{step:?} was let through");
        }
        for step in &steps {
            assert!(check_step(step).is_ok(), "{step:?} was refused");
        }
    }

    #[cfg(unix)]
    #[test]
    fn links_inside_the_folder_are_never_followed() {
        use std::os::unix::fs::symlink;
        let dir = tempfile::tempdir().unwrap();
        let outside = dir.path().join("outside");
        std::fs::create_dir_all(outside.join("deep")).unwrap();
        std::fs::write(outside.join("theirs.md"), "outside\n").unwrap();
        let home = Home::under(&dir.path().join("env"));
        let c = &home.folder;
        std::fs::create_dir_all(c.join("skills")).unwrap();
        std::fs::create_dir_all(c.join("agents")).unwrap();
        std::fs::create_dir_all(c.join("commands")).unwrap();
        // A folder link one part down, a file link as the last part, a
        // link to nothing, and a link where the temporary file goes.
        symlink(outside.join("deep"), c.join("skills/a")).unwrap();
        symlink(outside.join("theirs.md"), c.join("agents/r.md")).unwrap();
        symlink(outside.join("none.md"), c.join("commands/s.md")).unwrap();
        symlink(outside.join("made.md"), c.join("commands/t.md")).unwrap();
        let pid = std::process::id();
        symlink(
            outside.join("planted.md"),
            c.join(format!(".CLAUDE.md.a52-{pid}.new")),
        )
        .unwrap();
        symlink(outside.join("record.json"), c.join(RECORD)).unwrap();
        let plan = Plan {
            files: [
                "skills/a/SKILL.md",
                "agents/r.md",
                "commands/s.md",
                "CLAUDE.md",
            ]
            .map(|path| Write {
                path: path.into(),
                text: "brought\n".into(),
            })
            .into(),
            ..Plan::default()
        };
        let brought = apply(&home, &plan, false, &mut |_| Ok(())).unwrap();
        assert_eq!(
            brought.kept,
            ["skills/a/SKILL.md", "agents/r.md", "commands/s.md"]
        );
        assert_eq!(brought.written, ["CLAUDE.md"]);
        assert_eq!(read(c, "CLAUDE.md"), "brought\n");
        let mut names: Vec<_> = std::fs::read_dir(&outside)
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        names.sort();
        assert_eq!(
            names,
            ["deep", "theirs.md"],
            "something was written outside"
        );
        assert_eq!(std::fs::read_dir(outside.join("deep")).unwrap().count(), 0);
        assert_eq!(read(&outside, "theirs.md"), "outside\n");
        // The record that was a link is now a file of Align52's.
        assert!(std::fs::symlink_metadata(c.join(RECORD)).unwrap().is_file());
    }

    #[cfg(unix)]
    #[test]
    fn a_settings_file_that_is_a_link_is_kept() {
        use std::os::unix::fs::symlink;
        let dir = tempfile::tempdir().unwrap();
        let outside = dir.path().join("settings.json");
        std::fs::write(&outside, "{\"model\":\"theirs\"}").unwrap();
        let home = Home::under(&dir.path().join("env"));
        std::fs::create_dir_all(&home.folder).unwrap();
        symlink(&outside, home.folder.join("settings.json")).unwrap();
        let mut plan = Plan::default();
        plan.settings.insert("model".into(), "opus".into());
        let brought = apply(&home, &plan, false, &mut |_| Ok(())).unwrap();
        assert_eq!(brought.kept, ["settings.json"]);
        assert_eq!(read(dir.path(), "settings.json"), "{\"model\":\"theirs\"}");
    }

    #[test]
    fn a_plan_in_parts_brings_the_same() {
        let (_src, here) = source();
        let plan = plan_from(&here, &inventory_of(&here));
        let whole_dir = tempfile::tempdir().unwrap();
        let at_once = apply(
            &Home::under(whole_dir.path()),
            &plan,
            false,
            &mut |_| Ok(()),
        )
        .unwrap();
        let parts = plan.clone().parts(100);
        assert!(parts.len() > 2);
        assert!(
            parts[1..]
                .iter()
                .all(|p| p.steps.is_empty() && p.settings.is_empty())
        );
        let dir = tempfile::tempdir().unwrap();
        let there = Home::under(dir.path());
        let mut brought = Brought::default();
        for part in &parts {
            brought.merge(apply(&there, part, false, &mut |_| Ok(())).unwrap());
        }
        assert_eq!(brought.lines(), at_once.lines());
        let record: Record = serde_json::from_str(&read(&there.folder, RECORD)).unwrap();
        assert_eq!(record.files.len(), plan.files.len());
    }

    #[test]
    fn url_path_secrets_and_short_query_tokens_hold_entries_back() {
        let dir = tempfile::tempdir().unwrap();
        let home = Home::under(dir.path());
        std::fs::create_dir_all(&home.folder).unwrap();
        put(
            &home.folder,
            "commands/webhook.md",
            "Call https://mcp.example/sse/a1b2c3d4e5f60718293a4b5c6d7e8f90\n",
        );
        std::fs::write(
            &home.servers,
            r#"{"mcpServers":{
                "path-secret":{"type":"http","url":"https://mcp.example/sse/a1b2c3d4e5f60718293a4b5c6d7e8f90"},
                "short-t":{"type":"http","url":"https://mcp.example/sse?t=Ab3x9Kp2qR"},
                "short-x":{"type":"http","url":"https://mcp.example/sse?x=9f8a7b6c5d4e"},
                "clean":{"type":"http","url":"https://mcp.example/v1/sse?transport=sse"}
            }}"#,
        )
        .unwrap();
        let inv = inventory_of(&home);
        for name in ["path-secret", "short-t", "short-x"] {
            let s = inv.servers.iter().find(|s| s.name == name).unwrap();
            assert!(s.holds_key, "{name} should be flagged as holds_key");
        }
        let clean = inv.servers.iter().find(|s| s.name == "clean").unwrap();
        assert!(!clean.holds_key, "clean server should not be flagged");
        let plan = plan_from(&home, &inv);
        let step_names: Vec<&str> = plan
            .steps
            .iter()
            .filter_map(|s| match s {
                Step::Server { name, .. } => Some(name.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(step_names, ["clean"]);
        assert!(
            !plan.files.iter().any(|f| f.path == "commands/webhook.md"),
            "file with path-token URL must not travel"
        );
    }

    #[test]
    fn only_https_server_addresses_travel() {
        let def = |transport: &str, url: &str| Definition {
            transport: transport.into(),
            url: Some(url.into()),
            ..Definition::default()
        };
        assert!(!defined(&def("http", "http://mcp.example/sse")));
        assert!(!defined(&def("sse", "http://127.0.0.1:8080/sse")));
        assert!(defined(&def("http", "https://mcp.example/sse")));
        assert!(defined(&def("sse", "https://mcp.example/sse")));
    }

    #[cfg(unix)]
    #[test]
    fn four_settings_files_enforce_symlink_containment() {
        use std::os::unix::fs::symlink;
        let dir = tempfile::tempdir().unwrap();
        let outside = dir.path().join("outside");
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::write(outside.join("settings.json"), r#"{"model":"opus"}"#).unwrap();
        std::fs::write(
            outside.join("known_marketplaces.json"),
            r#"{"m":{"source":{"source":"github","repo":"o/r"}}}"#,
        )
        .unwrap();
        std::fs::write(
            outside.join("installed_plugins.json"),
            r#"{"plugins":{"p@m":[{"scope":"user"}]}}"#,
        )
        .unwrap();
        std::fs::write(
            outside.join("claude.json"),
            r#"{"mcpServers":{"s":{"type":"http","url":"https://mcp.example/sse"}}}"#,
        )
        .unwrap();

        let home = Home::under(&dir.path().join("home"));
        std::fs::create_dir_all(home.folder.join("plugins")).unwrap();
        symlink(
            outside.join("settings.json"),
            home.folder.join("settings.json"),
        )
        .unwrap();
        symlink(
            outside.join("known_marketplaces.json"),
            home.folder.join("plugins/known_marketplaces.json"),
        )
        .unwrap();
        symlink(
            outside.join("installed_plugins.json"),
            home.folder.join("plugins/installed_plugins.json"),
        )
        .unwrap();
        symlink(outside.join("claude.json"), &home.servers).unwrap();

        let inv = inventory_of(&home);
        assert!(
            inv.settings.is_empty(),
            "linked settings.json must not be read"
        );
        assert!(
            inv.marketplaces.is_empty(),
            "linked known_marketplaces.json must not be read"
        );
        assert!(
            inv.plugins.is_empty(),
            "linked installed_plugins.json must not be read"
        );
        assert!(
            inv.servers.is_empty(),
            "linked .claude.json must not be read"
        );
        let plan = plan_from(&home, &inv);
        assert!(plan.settings.is_empty());
        assert!(plan.steps.is_empty());
        for expected in [
            "settings.json",
            "plugins/known_marketplaces.json",
            "plugins/installed_plugins.json",
            ".claude.json",
        ] {
            assert!(
                inv.outside.iter().any(|p| p == expected),
                "missing {expected} in {:?}",
                inv.outside
            );
        }
    }

    #[test]
    fn bypass_permissions_does_not_travel() {
        let dir = tempfile::tempdir().unwrap();
        let home = Home::under(dir.path());
        put(
            &home.folder,
            "settings.json",
            r#"{"model":"opus","permissions":{"defaultMode":"bypassPermissions","allow":["Bash(npm test)"]}}"#,
        );
        let plan = plan_from(&home, &inventory_of(&home));
        let perms = plan.settings.get("permissions").unwrap();
        assert!(perms.get("defaultMode").is_none(), "{perms}");
        assert_eq!(perms["allow"][0], "Bash(npm test)");
        assert!(
            plan.left.iter().any(|l| l.contains("bypassPermissions")),
            "{:?}",
            plan.left
        );

        // When permissions only sets defaultMode: bypassPermissions, permissions is omitted entirely.
        put(
            &home.folder,
            "settings.json",
            r#"{"model":"opus","permissions":{"defaultMode":"bypassPermissions"}}"#,
        );
        let plan_only = plan_from(&home, &inventory_of(&home));
        assert!(!plan_only.settings.contains_key("permissions"));

        // apply() also refuses a plan that still carries bypassPermissions.
        let mut bad = Plan::default();
        bad.settings.insert(
            "permissions".into(),
            serde_json::json!({"defaultMode": "bypassPermissions"}),
        );
        let dest = Home::under(&dir.path().join("dest"));
        assert!(apply(&dest, &bad, false, &mut |_| Ok(())).is_err());
    }
}
