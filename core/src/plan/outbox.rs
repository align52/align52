//! A group enters and leaves the private runner database in a single transaction.
use super::board::PendingOp;
use super::*;
use rusqlite::{Connection, OptionalExtension, params};

pub(super) const GROUPS: usize = 128;
pub(super) const BYTES: usize = 32 * 1024 * 1024;
pub(super) fn full() -> Error {
    Error::new(Code::Conflict, "The board’s pending edits are full.")
}
fn storage<E: std::fmt::Display>(e: E) -> Error {
    Error::diagnostic("The pending board edits could not be saved.", e)
}
pub(super) struct Outbox(Connection);
impl Outbox {
    pub fn open(data: &Path) -> Result<Self, Error> {
        let path = data.join("board-outbox.sqlite");
        let db = Connection::open(&path).map_err(storage)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600))
                .map_err(storage)?;
        }
        db.execute_batch("PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS groups(seq INTEGER PRIMARY KEY, project TEXT NOT NULL, request TEXT UNIQUE NOT NULL, payload BLOB NOT NULL, size INTEGER NOT NULL, conflict TEXT);").map_err(storage)?;
        Ok(Self(db))
    }
    pub fn push(&mut self, ops: &[PendingOp]) -> Result<(), Error> {
        let edit = &ops.last().ok_or_else(full)?.forward;
        let size: usize = ops.iter().map(PendingOp::size).sum();
        let tx = self.0.transaction().map_err(storage)?;
        let project = edit.project.to_string();
        let (count, used, conflict): (i64, i64, Option<String>) = tx
            .query_row(
                "SELECT count(*),coalesce(sum(size),0),max(conflict) FROM groups WHERE project=?",
                [&project],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .map_err(storage)?;
        if let Some(reason) = conflict {
            return Err(Error::new(Code::Conflict, reason));
        }
        if count >= GROUPS as i64 || used + size as i64 > BYTES as i64 {
            return Err(full());
        }
        let payload = serde_json::to_vec(ops).map_err(storage)?;
        tx.execute(
            "INSERT INTO groups(project,request,payload,size) VALUES(?,?,?,?)",
            params![project, edit.request.to_string(), payload, size as i64],
        )
        .map_err(storage)?;
        tx.commit().map_err(storage)
    }
    pub fn discard_waiting(&mut self, project: Uuid, requests: &[Uuid]) -> Result<(), Error> {
        let tx = self.0.transaction().map_err(storage)?;
        for request in requests {
            tx.execute(
                "DELETE FROM groups WHERE project=? AND request=?",
                params![project.to_string(), request.to_string()],
            )
            .map_err(storage)?;
        }
        tx.commit().map_err(storage)
    }
    pub fn pending(
        &self,
        project: Uuid,
        discard: Option<Uuid>,
    ) -> Result<Vec<align52_proto::board::PendingEdit>, Error> {
        if let Some(request) = discard {
            self.0
                .execute(
                    "DELETE FROM groups WHERE project=? AND request=? AND conflict IS NOT NULL",
                    params![project.to_string(), request.to_string()],
                )
                .map_err(storage)?;
        }
        let mut rows = self
            .0
            .prepare("SELECT request,conflict FROM groups WHERE project=? ORDER BY seq")
            .map_err(storage)?;
        let rows = rows
            .query_map([project.to_string()], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?))
            })
            .map_err(storage)?;
        rows.map(|row| {
            let (id, conflict) = row.map_err(storage)?;
            Ok(align52_proto::board::PendingEdit {
                request: id.parse().map_err(storage)?,
                conflict,
            })
        })
        .collect()
    }
    pub fn first(&self, project: Uuid) -> Result<Option<Vec<PendingOp>>, Error> {
        let row: Option<(Vec<u8>, Option<String>)> = self
            .0
            .query_row(
                "SELECT payload,conflict FROM groups WHERE project=? ORDER BY seq LIMIT 1",
                [project.to_string()],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(storage)?;
        match row {
            Some((_, Some(reason))) => Err(Error::new(Code::Conflict, reason)),
            Some((raw, None)) => serde_json::from_slice(&raw).map(Some).map_err(storage),
            None => Ok(None),
        }
    }
    pub fn applied(&self, request: Uuid) -> Result<(), Error> {
        self.0
            .execute("DELETE FROM groups WHERE request=?", [request.to_string()])
            .map_err(storage)?;
        Ok(())
    }
    pub fn stop(&self, request: Uuid, reason: &str) -> Result<(), Error> {
        self.0
            .execute(
                "UPDATE groups SET conflict=? WHERE request=?",
                params![reason, request.to_string()],
            )
            .map_err(storage)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use align52_proto::board::{BoardActor, BoardForward};
    #[test]
    fn board_outbox_reserves_capacity_per_project_and_preserves_a_blocked_head() {
        let home = tempfile::tempdir().unwrap();
        let (one, two) = (Uuid::new_v4(), Uuid::new_v4());
        let id = ProjectId::mint();
        let op = |project| {
            PendingOp::new(BoardForward {
                project,
                epoch: 1,
                request: Uuid::new_v4(),
                member_project_id: id,
                actor: BoardActor::Device,
                approval: None,
                samples: vec![],
                checkout: None,
                upload_group: None,
                name: "pages.edit".into(),
                args: serde_json::json!({"edit":{"kind":"save_note","text":"a"}}),
            })
        };
        let mut q = Outbox::open(home.path()).unwrap();
        let mut ids = Vec::new();
        for _ in 0..GROUPS {
            let f = op(one);
            ids.push(f.forward.request);
            q.push(&[f]).unwrap();
        }
        assert_eq!(q.push(&[op(one)]), Err(full()));
        q.push(&[op(two)]).unwrap();
        q.stop(ids[0], "The page changed. Read it again.").unwrap();
        drop(q);
        let mut q = Outbox::open(home.path()).unwrap();
        assert!(matches!(q.first(one),Err(e) if e.code==Code::Conflict));
        assert_eq!(q.pending(one, None).unwrap()[0].request, ids[0]);
        assert_eq!(q.pending(one, Some(ids[0])).unwrap().len(), GROUPS - 1);
        assert_eq!(q.first(one).unwrap().unwrap()[0].forward.request, ids[1]);
        // Reconnecting may repeat the instruction on another checkout.
        // Leave newer edits, other boards and the old conflict-only call intact.
        let other = q.pending(two, None).unwrap()[0].request;
        assert_eq!(q.pending(one, Some(ids[1])).unwrap().len(), GROUPS - 1);
        for _ in 0..2 {
            q.discard_waiting(one, &[ids[1], ids[2], other]).unwrap();
        }
        let remaining = q.pending(one, None).unwrap();
        assert_eq!(remaining.len(), GROUPS - 3);
        assert_eq!(remaining[0].request, ids[3]);
        assert_eq!(q.pending(two, None).unwrap()[0].request, other);
        // Place the second project exactly at its byte limit without constructing a
        // 32 MiB JSON fixture. Its next atomic reservation must fail independently.
        q.0.execute(
            "UPDATE groups SET size=? WHERE project=?",
            params![BYTES as i64, two.to_string()],
        )
        .unwrap();
        assert_eq!(q.push(&[op(two)]), Err(full()));
        q.push(&[op(one)]).unwrap();
    }
}
