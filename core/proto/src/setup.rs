//! Bringing a person's agent setup to an environment (agent-setup notes §3):
//! the plan this computer's core makes and the environment's core applies,
//! and what applying it brought. The core's `agents::setup` makes and
//! checks them; here they are only what travels.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::BTreeSet;

/// The most bytes of one part of a plan as JSON, so that a part fits a
/// call's frame ([`crate::MAX_FRAME`]) with room to spare.
pub const PART_LIMIT: usize = 640 << 10;

/// Which part of this computer's plan to read: the first is 0.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct PlanPart {
    pub part: u32,
}

/// One part of the plan that brings this computer's setup, and how many
/// parts it has. Each part is applied by itself.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct PlanPage {
    pub plan: Plan,
    pub part: u32,
    pub parts: u32,
}

/// A part of a plan to apply on an environment, and whether the person
/// marked that environment, on this computer, as used by other people.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(deny_unknown_fields)]
pub struct BringPlan {
    pub plan: Plan,
    pub shared: bool,
}

/// What bringing the setup of this computer to an environment does there.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(deny_unknown_fields)]
pub struct Plan {
    /// Files written into the agent's configuration folder.
    pub files: Vec<Write>,
    /// Keys of `settings.json`, each merged by itself.
    #[cfg_attr(test, ts(type = "Record<string, unknown>"))]
    pub settings: Map<String, Value>,
    /// The agent's own commands, in order: marketplaces, plugins, servers.
    pub steps: Vec<Step>,
    /// The servers set up without their keys, which the person enters on
    /// that machine.
    pub needs_key: Vec<String>,
    /// What is not brought, each as a sentence that says why.
    pub left: Vec<String>,
}

/// A file of the plan: its path in the configuration folder and its text.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(deny_unknown_fields)]
pub struct Write {
    pub path: String,
    pub text: String,
}

/// One of Claude Code's own commands, run there as the person. The program
/// is always Claude Code's; a plan names only one of these three.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Step {
    /// `claude plugin marketplace add <source>`.
    Marketplace { name: String, source: String },
    /// `claude plugin install <id> --scope user`.
    Plugin { id: String },
    /// `claude mcp add-json --scope user <name> <definition>`.
    Server {
        name: String,
        definition: Definition,
    },
}

/// What starts an MCP server, as `claude mcp add-json` takes it, without
/// its variables and headers.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct Definition {
    /// `stdio`, `http` or `sse`.
    #[serde(rename = "type")]
    pub transport: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub command: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[cfg_attr(test, ts(as = "Option<Vec<String>>", optional))]
    pub args: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub url: Option<String>,
}

impl Step {
    /// The arguments of Claude Code's program that take this step.
    pub fn args(&self) -> Vec<String> {
        let words = |list: &[&str]| list.iter().map(|w| (*w).to_owned()).collect::<Vec<_>>();
        match self {
            Step::Marketplace { source, .. } => {
                let mut args = words(&["plugin", "marketplace", "add"]);
                args.push(source.clone());
                args
            }
            Step::Plugin { id } => {
                let mut args = words(&["plugin", "install"]);
                args.extend([id.clone(), "--scope".into(), "user".into()]);
                args
            }
            Step::Server { name, definition } => {
                let mut args = words(&["mcp", "add-json", "--scope", "user"]);
                let json = serde_json::to_string(definition).unwrap_or_default();
                args.extend([name.clone(), json]);
                args
            }
        }
    }

    /// What it does, after "could not".
    pub fn what(&self) -> String {
        match self {
            Step::Marketplace { name, .. } => format!("add the marketplace {name}"),
            Step::Plugin { id } => format!("install the plugin {id}"),
            Step::Server { name, .. } => format!("set up the MCP server {name}"),
        }
    }
}

/// What a bring did there: what is now there as on this computer, what was
/// kept as the person has it, and what needs them.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct Brought {
    /// The files of the plan that are there as on this computer.
    pub files: Vec<String>,
    /// The plugins that are installed there.
    pub plugins: Vec<String>,
    /// The MCP servers that are set up there.
    pub servers: Vec<String>,
    /// What Align52 wrote this time: files, and `settings.json` keys as
    /// `settings.json: <key>`.
    pub written: Vec<String>,
    /// What was there or was removed there and is kept as the person has
    /// it, the same way.
    pub kept: Vec<String>,
    /// The servers set up this time that need their key on that machine.
    pub needs_key: Vec<String>,
    /// What could not be done, each a sentence.
    pub failed: Vec<String>,
    /// What was not brought, each a sentence (the plan's).
    pub left: Vec<String>,
}

impl Brought {
    /// What was brought, as the lines of "What was brought": a kind and how
    /// many, only for kinds there are, in the mockup's order and words.
    pub fn lines(&self) -> Vec<(&'static str, String)> {
        let under = |folder: &str| {
            let inside = |path: &&String| path.starts_with(&format!("{folder}/"));
            self.files.iter().filter(inside).count()
        };
        let skills: BTreeSet<_> = (self.files.iter())
            .filter(|path| path.starts_with("skills/"))
            .filter_map(|path| path.split('/').nth(1))
            .collect();
        let instructions = self.files.iter().filter(|p| *p == "CLAUDE.md").count();
        let files = |n: usize| format!("{n} file{}", if n == 1 { "" } else { "s" });
        let all = [
            ("Instructions", instructions, files(instructions)),
            ("Skills", skills.len(), skills.len().to_string()),
            ("Subagents", under("agents"), under("agents").to_string()),
            ("Commands", under("commands"), under("commands").to_string()),
            (
                "Plugins",
                self.plugins.len(),
                self.plugins.len().to_string(),
            ),
            (
                "MCP servers",
                self.servers.len(),
                self.servers.len().to_string(),
            ),
        ];
        (all.into_iter())
            .filter(|(_, n, _)| *n > 0)
            .map(|(kind, _, said)| (kind, said))
            .collect()
    }

    /// The quiet line about servers whose key is entered on `environment`,
    /// when there are any: "One MCP server needs its key on build-box."
    pub fn needs_key_line(&self, environment: &str) -> Option<String> {
        match self.needs_key.len() {
            0 => None,
            1 => Some(format!("One MCP server needs its key on {environment}.")),
            n => Some(format!("{n} MCP servers need their keys on {environment}.")),
        }
    }

    /// Adds what applying another part of the same plan did ([`Plan::parts`]).
    pub fn merge(&mut self, other: Brought) {
        let lists = [
            (&mut self.files, other.files),
            (&mut self.plugins, other.plugins),
            (&mut self.servers, other.servers),
            (&mut self.written, other.written),
            (&mut self.kept, other.kept),
            (&mut self.needs_key, other.needs_key),
            (&mut self.failed, other.failed),
            (&mut self.left, other.left),
        ];
        for (list, more) in lists {
            for item in more {
                if !list.contains(&item) {
                    list.push(item);
                }
            }
        }
    }
}

impl Plan {
    /// The plan cut into parts that each hold at most about `limit` bytes
    /// of files as JSON, so that each fits one call. The first part carries
    /// the settings, the steps and what is left; each part is applied by
    /// itself, and their results add up ([`Brought::merge`]). A file that
    /// alone is larger than `limit` is left out, and said so in the first
    /// part's `left`.
    pub fn parts(self, limit: usize) -> Vec<Plan> {
        let Plan {
            files,
            settings,
            steps,
            needs_key,
            mut left,
        } = self;
        let mut rest = vec![Plan::default()];
        let mut size = 0;
        for file in files {
            let bytes = serde_json::to_string(&file).map_or(usize::MAX, |json| json.len());
            if bytes > limit {
                left.push(format!(
                    "{} is too large to send, so it is not brought.",
                    file.path
                ));
                continue;
            }
            if size + bytes > limit && size > 0 {
                rest.push(Plan::default());
                size = 0;
            }
            size += bytes;
            rest.last_mut().expect("there is a part").files.push(file);
        }
        let first = &mut rest[0];
        first.settings = settings;
        first.steps = steps;
        first.needs_key = needs_key;
        first.left = left;
        rest
    }
}
