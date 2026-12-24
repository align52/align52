use align52_proto::{
    target::{compose, Hop, Target},
    Uuid,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::fs;
use std::io::{self, Write};
use std::path::Path;

#[derive(Serialize, Deserialize)]
pub struct Store {
    v: u8,
    pub environments: Vec<Target>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    commands: BTreeMap<Uuid, BTreeMap<String, String>>,
    /// Environments whose removal of Align52 has no known outcome: this computer connects to them only when the
    /// person asks, since connecting sets Align52 up there again.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    unsure: BTreeSet<Uuid>,
}
pub fn validate(name: &str, hops: &[Hop]) -> Result<(), String> {
    if name.trim().is_empty() || name.len() > 256 || name.chars().any(char::is_control) {
        return Err("Enter a name for the environment.".into());
    }
    if hops.is_empty() || hops.len() > 16 {
        return Err("Choose between one and sixteen environment hops.".into());
    }
    if !cfg!(windows) && matches!(hops.first(), Some(Hop::Wsl { .. })) {
        return Err("WSL environments need a Windows laptop.".into());
    }
    if serde_json::to_vec(hops).unwrap().len() > 16384 {
        return Err("The environment route is too long.".into());
    }
    compose(hops, &["true".into()]).map_err(|why| format!("The environment route is invalid ({why})."))?;
    Ok(())
}
impl Store {
    pub fn load(data: &Path) -> Result<Self, String> {
        let file = match fs::File::open(data.join("environments.json")) {
            Ok(f) => f,
            Err(e) if e.kind() == io::ErrorKind::NotFound => {
                return Ok(Self {
                    v: 1,
                    environments: vec![],
                    commands: Default::default(),
                    unsure: Default::default(),
                });
            }
            Err(_) => return Err("The saved environments could not be opened.".into()),
        };
        let saved: Self = serde_json::from_reader(file).map_err(|_| "The saved environments could not be read.")?;
        if saved.v != 1 {
            return Err("This version of Align52 cannot edit the saved environments.".into());
        }
        let mut ids = HashSet::new();
        for t in &saved.environments {
            if t.id.is_nil() || !ids.insert(t.id) {
                return Err("The environment file contains an invalid identity.".into());
            }
            validate(&t.name, &t.hops)?;
        }
        Ok(saved)
    }
    #[cfg(test)]
    pub fn add(&mut self, data: &Path, name: String, hops: Vec<Hop>) -> Result<Uuid, String> {
        self.add_connection(data, name, hops, None)
    }
    pub fn add_connection(
        &mut self,
        data: &Path,
        name: String,
        hops: Vec<Hop>,
        returning: Option<Uuid>,
    ) -> Result<Uuid, String> {
        validate(&name, &hops)?;
        let id = returning.unwrap_or_else(Uuid::new_v4);
        self.environments.push(Target { id, name, hops });
        if let Err(e) = self.save(data) {
            self.environments.pop();
            return Err(e);
        }
        Ok(id)
    }
    pub fn update(&mut self, data: &Path, id: Uuid, name: String, hops: Vec<Hop>) -> Result<bool, String> {
        validate(&name, &hops)?;
        let pos = self.environments.iter().position(|t| t.id == id).ok_or("Choose a saved environment.")?;
        let previous = std::mem::replace(&mut self.environments[pos], Target { id, name, hops });
        let reroute = serde_json::to_value(&previous.hops).unwrap()
            != serde_json::to_value(&self.environments[pos].hops).unwrap();
        let commands = if reroute { self.commands.remove(&id) } else { None };
        if let Err(e) = self.save(data) {
            self.environments[pos] = previous;
            if let Some(commands) = commands {
                self.commands.insert(id, commands);
            }
            return Err(e);
        }
        Ok(reroute)
    }
    pub fn remove(&mut self, data: &Path, id: Uuid) -> Result<(), String> {
        let pos = self.environments.iter().position(|t| t.id == id).ok_or("Choose a saved environment.")?;
        let previous = self.environments.remove(pos);
        let commands = self.commands.remove(&id);
        let unsure = self.unsure.remove(&id);
        if let Err(e) = self.save(data) {
            self.environments.insert(pos, previous);
            if let Some(commands) = commands {
                self.commands.insert(id, commands);
            }
            if unsure {
                self.unsure.insert(id);
            }
            return Err(e);
        }
        Ok(())
    }
    /// Whether the outcome of removing Align52 from `id` is not known.
    pub fn unsure(&self, id: Uuid) -> bool {
        self.unsure.contains(&id)
    }
    pub fn set_unsure(&mut self, data: &Path, id: Uuid, unsure: bool) -> Result<(), String> {
        let changed = if unsure { self.unsure.insert(id) } else { self.unsure.remove(&id) };
        if changed {
            if let Err(e) = self.save(data) {
                if unsure {
                    self.unsure.remove(&id)
                } else {
                    self.unsure.insert(id)
                };
                return Err(e);
            }
        }
        Ok(())
    }
    pub fn command(&self, id: Uuid, agent: &str) -> Option<&str> {
        self.commands.get(&id)?.get(agent).map(String::as_str)
    }

    pub fn masked_commands(&self, id: Uuid) -> Result<BTreeMap<String, String>, String> {
        self.commands
            .get(&id)
            .into_iter()
            .flatten()
            .map(|(agent, value)| Ok((agent.clone(), align52_core::agents::public_command(value)?)))
            .collect()
    }

    pub fn set_command(&mut self, data: &Path, id: Uuid, agent: &str, typed: &str) -> Result<(), String> {
        if !self.environments.iter().any(|t| t.id == id) {
            return Err("Choose a saved environment.".into());
        }
        let adapter = align52_core::agents::find(agent).ok_or("Choose an installed agent.")?;
        let command = align52_core::agents::restore_command(typed.trim(), self.command(id, agent));
        align52_core::agents::judge_environment(adapter, &command)
            .map_err(|_| "The environment start command is invalid.")?;
        let mut updated = self.commands.get(&id).cloned().unwrap_or_default();
        if command.is_empty() {
            updated.remove(agent);
        } else {
            updated.insert(agent.into(), command);
        }
        let previous = self.commands.insert(id, updated);
        if let Err(e) = self.save(data) {
            self.commands.remove(&id);
            if let Some(previous) = previous {
                self.commands.insert(id, previous);
            }
            return Err(e);
        }
        Ok(())
    }
    fn save(&self, data: &Path) -> Result<(), String> {
        let write = || -> io::Result<()> {
            let mut next = tempfile::NamedTempFile::new_in(data)?;
            serde_json::to_writer(&mut next, self)?;
            next.write_all(b"\n")?;
            next.as_file().sync_all()?;
            next.persist(data.join("environments.json"))?;
            Ok(())
        };
        write().map_err(|_| "The environments could not be saved.".into())
    }
}

/// R5 writes this mapping. An unreadable owner map cannot authorize forgetting
/// a machine which might still own someone's board.
pub fn can_remove(data: &Path, id: Uuid) -> Result<(), String> {
    let file = match fs::File::open(data.join("project-environments.json")) {
        Ok(f) => f,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(_) => return Err("The board owner map could not be opened.".into()),
    };
    #[derive(Deserialize)]
    struct Map {
        v: u8,
        projects: Vec<Owner>,
        #[serde(default)]
        sandboxes: Vec<Child>,
    }
    #[derive(Deserialize)]
    struct Child {
        parent: Uuid,
    }
    #[derive(Deserialize)]
    struct Owner {
        owner: Uuid,
        #[serde(default)]
        members: Vec<Place>,
    }
    #[derive(Deserialize)]
    struct Place {
        target: Uuid,
    }
    let map: Map = serde_json::from_reader(file).map_err(|_| "The board owner map could not be read.")?;
    if map.v != 1 {
        return Err("This app cannot read the board owner map.".into());
    }
    if map.projects.iter().any(|p| p.owner == id) {
        return Err("Transfer this environment’s boards before removing it.".into());
    }
    if map.projects.iter().any(|p| p.members.iter().any(|m| m.target == id))
        || map.sandboxes.iter().any(|s| s.parent == id)
    {
        return Err("Take this machine out of its projects first.".into());
    }
    Ok(())
}
