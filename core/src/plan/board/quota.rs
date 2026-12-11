//! Member-attributed growth is charged under the project writer lock.
//! The counter travels with the board and survives receipt retirement.
use super::*;

const LIMIT: u64 = 128 * 1024 * 1024;
const FILE_COST: u64 = 4096;

pub(in crate::plan) fn location(
    plan: &Plan,
    origin: Uuid,
    project: Uuid,
) -> Result<PathBuf, Error> {
    plan.document(&format!("board-requests/{}/{}/usage.json", origin, project))
}

pub(in crate::plan) fn growth(before: Option<&str>, after: Option<&str>) -> u64 {
    after.map_or(0, |s| {
        s.len().saturating_sub(before.map_or(0, str::len)) as u64
            + if before.is_none() { FILE_COST } else { 0 }
    })
}
fn charge(path: &Path, growth: u64) -> Result<files::Replacement, Error> {
    let before = files::optional(path)?;
    let used: u64 = before
        .as_deref()
        .map(serde_json::from_str)
        .transpose()
        .map_err(files::read_err)?
        .unwrap_or(0);
    let next = used.saturating_add(growth);
    if next > LIMIT {
        return Err(Error::new(
            Code::Conflict,
            "This environment has reached its 128 MiB board storage quota.",
        ));
    }
    Ok(files::Replacement {
        path: path.to_owned(),
        before,
        after: Some(next.to_string()),
    })
}

impl Plan {
    pub(in crate::plan) fn quota_edit(
        &self,
        edits: &[files::Replacement],
    ) -> Result<Option<files::Replacement>, Error> {
        let Some(path) = &self.member_quota else {
            return Ok(None);
        };
        let size = edits
            .iter()
            .map(|e| growth(e.before.as_deref(), e.after.as_deref()))
            .sum();
        Ok(Some(charge(path, size)?))
    }

    pub(in crate::plan) fn new_asset(&self, path: &Path, bytes: &[u8]) -> Result<(), Error> {
        if let Some(ledger) = &self.member_quota {
            // Reserve before publication. A crash can overcharge one asset but cannot
            // publish uncharged bytes. A retry of a published digest skips this path.
            files::commit(&[charge(ledger, bytes.len() as u64 + FILE_COST)?])?;
        }
        files::atomic(path, bytes)
    }
}

pub(super) fn retire(root: &Path, board: &ProjectBoard, epoch: u32) -> Result<(), Error> {
    for member in &board.members {
        let path = files::path(
            root,
            &format!("{DIR}/board-requests/{}/{}", member.target, board.project),
        )?;
        let entries = match fs::read_dir(&path) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
            r => r.map_err(files::read_err)?,
        };
        for entry in entries {
            let entry = entry.map_err(files::read_err)?;
            if entry
                .file_name()
                .to_str()
                .and_then(|n| n.parse::<u32>().ok())
                .is_some_and(|n| n < epoch)
                && entry.file_type().map_err(files::read_err)?.is_dir()
            {
                fs::remove_dir_all(entry.path()).map_err(files::write_err)?;
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn charge_is_per_member_and_refuses_before_new_bytes_are_written() {
        let dir = tempfile::tempdir().unwrap();
        let a = dir.path().join("first");
        let b = dir.path().join("second");
        files::commit(&[charge(&a, LIMIT).unwrap()]).unwrap();
        assert!(charge(&a, 1).err().unwrap().message.contains("quota"));
        assert!(charge(&b, 1).is_ok());
        let mut plan = Plan::load(dir.path()).unwrap();
        plan.member_quota = Some(a.clone());
        let asset = dir.path().join("asset");
        assert!(
            plan.new_asset(&asset, b"content")
                .unwrap_err()
                .message
                .contains("quota")
        );
        assert!(!asset.exists());
        let member = Member {
            target: Uuid::new_v4(),
            project_id: ProjectId::mint(),
            checkout: "/fixture".into(),
        };
        let board = ProjectBoard {
            project: Uuid::new_v4(),
            owner: member.target,
            epoch: 2,
            members: vec![member.clone()],
        };
        let ledger = location(&plan, member.target, board.project).unwrap();
        let base = ledger.parent().unwrap();
        for epoch in ["1", "2"] {
            fs::create_dir_all(base.join(epoch)).unwrap();
            fs::write(base.join(epoch).join("receipt"), "record").unwrap();
        }
        fs::write(&ledger, "12").unwrap();
        retire(dir.path(), &board, 2).unwrap();
        assert!(!base.join("1").exists());
        assert!(base.join("2/receipt").exists());
        assert_eq!(fs::read_to_string(ledger).unwrap(), "12");
        assert_eq!(growth(None, Some("")), FILE_COST);
    }
}
