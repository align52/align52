//! Both checkout and data state are restartable. No operation accepts an absolute transfer path.
use super::*;

use std::io::{Read, Seek, Write};

const PARTS: [&str; 3] = ["pages", "record", "board-requests"];
fn moving() -> Error {
    invalid("The board transfer does not match the saved ownership change.")
}
fn safe(root: &Path, path: &str) -> Result<PathBuf, Error> {
    if !PARTS
        .iter()
        .any(|d| path.strip_prefix(d).is_some_and(|s| s.starts_with('/')))
    {
        return Err(moving());
    }
    if path.len() > 4096
        || path.split('/').any(|part| {
            let n = part.to_ascii_lowercase();
            let stem = n.split('.').next().unwrap_or("");
            part.ends_with(['.', ' '])
                || part.chars().any(char::is_control)
                || n == ".git"
                || n.starts_with("git~")
                || matches!(stem, "con" | "prn" | "aux" | "nul" | "conin$" | "conout$")
                || ["com", "lpt"].iter().any(|p| {
                    stem.strip_prefix(p)
                        .is_some_and(|s| s.len() == 1 && s.as_bytes()[0].is_ascii_digit())
                })
        })
    {
        return Err(moving());
    }
    files::path(root, path)
}
// A manifest page costs one metadata walk and at most 128 file hashes.
// Verification still covers every byte under the same lock.
fn assets(
    root: &Path,
    page: Option<&Option<String>>,
    cancelled: &dyn Fn() -> bool,
) -> Result<Vec<BoardAsset>, Error> {
    let mut names = std::collections::BTreeSet::new();
    let mut dirs = Vec::new();
    for dir in PARTS {
        let p = files::path(root, dir)?;
        if p.try_exists().map_err(files::read_err)? {
            dirs.push((dir.to_owned(), p));
        }
    }
    while let Some((base, dir)) = dirs.pop() {
        for entry in dir.read_dir().map_err(files::read_err)? {
            if cancelled() {
                return Err(moving());
            }
            let entry = entry.map_err(files::read_err)?;
            let name = entry.file_name().into_string().map_err(|_| moving())?;
            let path = format!("{base}/{name}");
            let ty = entry.file_type().map_err(files::read_err)?;
            let p = safe(root, &path)?;
            if ty.is_dir() {
                dirs.push((path, p));
            } else if !ty.is_file() {
                return Err(moving());
            } else if page.and_then(Option::as_ref).is_none_or(|a| path > *a) {
                names.insert(path);
                if page.is_some() && names.len() > 128 {
                    names.pop_last();
                }
            }
        }
    }
    names
        .into_iter()
        .map(|path| {
            if cancelled() {
                return Err(moving());
            }
            let p = safe(root, &path)?;
            let size = fs::metadata(&p).map_err(files::read_err)?.len();
            Ok(BoardAsset {
                path,
                bytes: Offset::new(size).ok_or_else(moving)?,
                digest: agreement::digest_until(&p, cancelled).map_err(files::read_err)?,
            })
        })
        .collect()
}
fn verify(root: &Path, digest: &str, cancelled: &dyn Fn() -> bool) -> Result<(), Error> {
    let bytes = serde_json::to_vec(&assets(root, None, cancelled)?).map_err(files::read_err)?;
    if agreement::digest(&bytes) != digest {
        return Err(invalid("The copied board did not match the owner’s board."));
    }
    Ok(())
}
fn update(cx: &mut Cx, s: Saved) -> Result<(), Error> {
    let mut next = cx.core.boards.saved.clone();
    next.insert(s.bind.project_id, s);
    let tx = cx.core.store.begin().map_err(effects::stored)?;
    tx.index_places(&next).map_err(effects::stored)?;
    persist(cx.core.terminals.data(), &next)?;
    tx.commit().map_err(effects::stored)?;
    cx.core.boards.saved = next;
    Ok(())
}
pub(crate) fn transfer(cx: &mut Cx, args: BoardTransfer) -> Option<Control> {
    match submit(cx, args) {
        Ok(None) => None,
        result => Some(call::RemoteBoardTransfer::reply(
            cx.id,
            result.map(Option::unwrap),
        )),
    }
}

fn submit(cx: &mut Cx, args: BoardTransfer) -> Result<Option<BoardResult>, Error> {
    let m = args.movement;
    let mut s = cx
        .core
        .boards
        .saved
        .values()
        .find(|s| s.bind.board.project == m.project)
        .cloned()
        .ok_or_else(denied)?;
    let id = s.bind.project_id;
    if cx.who != Caller::Device(s.device)
        || !cx
            .core
            .boards
            .links
            .get(&id)
            .and_then(Weak::upgrade)
            .is_some_and(|link| Rc::ptr_eq(&link, cx.link))
        || m.from == m.to
        || m.epoch == u32::MAX
        || m.transfer.is_nil()
        || s.bind.board.member(m.to).is_none()
    {
        return Err(denied());
    }
    if s.released == Some(m.transfer) && matches!(args.step, MoveStep::Release | MoveStep::Publish)
    {
        return Ok(Some(BoardResult {
            result: Value::Null,
        }));
    }
    if s.movement.as_ref().is_some_and(|other| other != &m) {
        return Err(moving());
    }
    if s.movement.as_ref() != Some(&m)
        && (!matches!(args.step, MoveStep::Freeze)
            || s.bind.board.epoch != m.epoch
            || s.bind.board.owner != m.from)
    {
        return Err(moving());
    }
    // Only the frozen asset steps are independent of live Core state.
    // Recheck the durable movement under the folder lock after queueing.
    if matches!(
        args.step,
        MoveStep::Manifest { .. }
            | MoveStep::Read { .. }
            | MoveStep::Write { .. }
            | MoveStep::Verify { .. }
            | MoveStep::Install { .. }
    ) {
        let data = cx.core.terminals.data().to_owned();
        let read_only = !matches!(args.step, MoveStep::Write { .. } | MoveStep::Install { .. });
        cx.link
            .ordered::<call::RemoteBoardTransfer>(cx.id, read_only, move |cancel| {
                let result = super::super::folder_lock_while(&s.root, None, cancel, |root| {
                    let current = load(&data)?;
                    if cancel()
                        || !current.get(&id).is_some_and(|v| {
                            v.movement.as_ref() == Some(&m)
                                && v.device == s.device
                                && v.root == s.root
                                && v.bind == s.bind
                        })
                    {
                        return Err(moving());
                    }
                    frozen(root, &s, &m, args.step, cancel)
                })?
                .ok_or_else(moving)?;
                Ok(BoardResult { result })
            });
        return Ok(None);
    }
    let root = s.root.clone();
    let result = super::super::folder_lock(&root, |root| {
        let dest = s.bind.member_target == m.to;
        let old = s.bind.member_target == m.from;
        let live = files::path(root, DIR)?;
        let stage = files::path(root, &format!(".align52/.board-transfer-{}", m.transfer))?;
        match args.step {
            MoveStep::Freeze => {
                if s.movement.is_none() {
                    if cx.core.boards.replaying.contains_key(&m.project)
                        || (cx
                            .core
                            .terminals
                            .data()
                            .join("board-outbox.sqlite")
                            .exists()
                            && outbox::Outbox::open(cx.core.terminals.data())?
                                .first(m.project)?
                                .is_some())
                    {
                        return Err(invalid(
                            "Settle pending board edits before transferring the board.",
                        ));
                    }
                    if old && cx.core.plans.cells.active_in(root) {
                        return Err(invalid(
                            "Stop the running board cell before transferring the board.",
                        ));
                    }
                    if old {
                        transaction::recover(root, root)?;
                    }
                    s.movement = Some(m);
                    update(cx, s)?;
                    cx.core.plans.close(id);
                }
            }
            MoveStep::Level if old => {
                return Ok(json!(
                    effects::read(cx.core, |tx| tx.plan_settings(id))?.level()
                ));
            }
            MoveStep::SetLevel { level } if dest => {
                s.moving_level = Some(level);
                update(cx, s)?;
            }
            MoveStep::Publish => {
                if dest {
                    let digest =
                        fs::read_to_string(stage.join("verified")).map_err(files::read_err)?;
                    verify(&live, &digest, &|| false)?;
                    let level = s.moving_level.ok_or_else(moving)?;
                    let mut settings = effects::read(cx.core, |tx| tx.plan_settings(id))?;
                    let old_level = settings.level();
                    settings.board_level = Some(level);
                    settings.agents_md = level != BoardLevel::Off;
                    effects::write(cx.core, |tx| {
                        tx.put_plan_settings(id, &settings).map_err(effects::stored)
                    })?;
                    if old_level != level {
                        super::on_board_level_changed(cx.core, id);
                    }
                }
                s.bind.owner_project_id = s.bind.board.member(m.to).ok_or_else(moving)?.project_id;
                s.bind.board.owner = m.to;
                s.bind.board.epoch = m.epoch + 1;
                update(cx, s)?;
            }
            MoveStep::Release
                if s.bind.board.epoch == m.epoch + 1 && s.bind.board.owner == m.to =>
            {
                if dest || old {
                    quota::retire(root, &s.bind.board, s.bind.board.epoch)?;
                    // Both owners have published the verified epoch. A retry only
                    // needs the saved binding from here, never the previous assets.
                    if stage.try_exists().map_err(files::read_err)? {
                        fs::remove_dir_all(&stage).map_err(files::write_err)?;
                    }
                }
                s.movement = None;
                s.moving_level = None;
                s.released = Some(m.transfer);
                update(cx, s)?;
            }
            _ => return Err(moving()),
        }
        Ok(Value::Null)
    })?;
    Ok(Some(BoardResult { result }))
}

// From the first write through the final fsync a mutation runs to
// completion, even if the caller disconnects.
fn frozen(
    root: &Path,
    s: &Saved,
    m: &BoardMove,
    step: MoveStep,
    cancel: &dyn Fn() -> bool,
) -> Result<Value, Error> {
    let dest = s.bind.member_target == m.to;
    let old = s.bind.member_target == m.from;
    let live = files::path(root, DIR)?;
    let stage = files::path(root, &format!(".align52/.board-transfer-{}", m.transfer))?;
    let next = files::path(&stage, "next")?;
    match step {
        MoveStep::Manifest { after } if old => {
            let entries = assets(&live, Some(&after), cancel)?;
            return Ok(json!(entries));
        }
        MoveStep::Read { file, offset } if old => {
            let mut f = fs::File::open(safe(&live, &file.path)?).map_err(files::read_err)?;
            f.seek(io::SeekFrom::Start(offset.into()))
                .map_err(files::read_err)?;
            let mut bytes = Vec::new();
            f.take(CHUNK as u64)
                .read_to_end(&mut bytes)
                .map_err(files::read_err)?;
            return Ok(json!(bytes));
        }
        MoveStep::Write {
            file,
            offset,
            bytes,
        } if dest => {
            if bytes.len() > CHUNK
                || u64::from(offset).saturating_add(bytes.len() as u64) > u64::from(file.bytes)
            {
                return Err(moving());
            }
            let path = safe(&next, &file.path)?;
            files::directories(path.parent().unwrap())?;
            let mut f = fs::OpenOptions::new()
                .create(true)
                .truncate(offset == Offset::ZERO)
                .write(true)
                .open(&path)
                .map_err(files::write_err)?;
            if f.seek(io::SeekFrom::End(0)).map_err(files::write_err)? != u64::from(offset) {
                return Err(conflict());
            }
            f.write_all(&bytes)
                .and_then(|_| f.sync_all())
                .map_err(files::write_err)?;
            files::sync_parent(&path)?;
        }
        MoveStep::Verify { digest } if dest => verify(&next, &digest, cancel)?,
        MoveStep::Install { digest } if dest => {
            if verify(&live, &digest, &|| false).is_err() {
                files::directories(&live)?;
                let backup = files::path(&stage, "previous")?;
                files::directories(&backup)?;
                for part in PARTS {
                    let target = files::path(&live, part)?;
                    let source = files::path(&next, part)?;
                    let saved = files::path(&backup, part)?;
                    let marker = stage.join(format!("saved-{part}"));
                    if !marker.try_exists().map_err(files::read_err)? {
                        if target.try_exists().map_err(files::read_err)?
                            && !saved.try_exists().map_err(files::read_err)?
                        {
                            fs::rename(&target, &saved).map_err(files::write_err)?;
                            files::sync_parent(&target)?;
                            files::sync_parent(&saved)?;
                        }
                        files::atomic(&marker, b"saved")?;
                    }
                    if source.try_exists().map_err(files::read_err)? {
                        fs::rename(&source, &target).map_err(files::write_err)?;
                        files::sync_parent(&target)?;
                        files::sync_parent(&source)?;
                    }
                }
                verify(&live, &digest, &|| false)?;
            }
            files::atomic(&stage.join("verified"), digest.as_bytes())?;
        }
        _ => return Err(moving()),
    }
    Ok(Value::Null)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn loop_repair_manifest_paginates_in_path_order_and_stops() {
        let home = tempfile::tempdir().unwrap();
        let dir = home.path().join("pages");
        fs::create_dir(&dir).unwrap();
        for n in (0..130).rev() {
            fs::write(dir.join(format!("{n:03}")), b"abc").unwrap();
        }
        let read = |after| assets(home.path(), Some(&after), &|| false).unwrap();
        let first = read(None);
        assert_eq!(first.len(), 128);
        let last = read(Some(first.last().unwrap().path.clone()));
        assert_eq!(last.len(), 2);
        let all = assets(home.path(), None, &|| false).unwrap();
        assert_eq!([first, last].concat(), all);
        assert!(assets(home.path(), None, &|| true).is_err());
    }
    #[test]
    fn transfer_paths_cannot_install_repository_metadata_or_device_names() {
        let root = tempfile::tempdir().unwrap();
        for path in [
            "pages/.git/config",
            "record/GIT~1/config",
            "pages/sub/NUL.txt",
            "board-requests/name.",
        ] {
            assert!(safe(root.path(), path).is_err(), "{path}");
        }
        assert!(safe(root.path(), "pages/files/digest").is_ok());
    }
}
