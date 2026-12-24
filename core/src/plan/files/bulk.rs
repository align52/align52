//! Check every previously seen record, including in-place changes that
//! leave the directory timestamp alone, with one syscall per buffer.
//! An unsupported attribute, unfamiliar layout or changed record always
//! falls back to the portable per-name check.
use super::*;
use std::os::fd::AsRawFd;

const COMMON: u32 = libc::ATTR_CMN_RETURNED_ATTRS
    | libc::ATTR_CMN_NAME
    | libc::ATTR_CMN_DEVID
    | libc::ATTR_CMN_OBJTYPE
    | libc::ATTR_CMN_MODTIME
    | libc::ATTR_CMN_CHGTIME
    | libc::ATTR_CMN_FILEID;
const FILE: u32 = libc::ATTR_FILE_DATALENGTH;

pub(super) fn unchanged<T>(dir: &Path, rows: &BTreeMap<String, Row<T>>) -> Option<()> {
    let fd = fs::File::open(dir).ok()?;
    let mut attrs = libc::attrlist {
        bitmapcount: libc::ATTR_BIT_MAP_COUNT,
        reserved: 0,
        commonattr: COMMON,
        volattr: 0,
        dirattr: 0,
        fileattr: FILE,
        forkattr: 0,
    };
    let mut buffer = vec![0u8; 256 * 1024];
    let mut matched = 0;
    let mut key = String::from("record/");
    loop {
        // SAFETY: fd and attrs outlive this call. The kernel writes at
        // most buffer.len() bytes. Decode as bytes, without casting or
        // dereferencing any pointers from the variable-length results.
        #[allow(unsafe_code)]
        let n = unsafe {
            libc::getattrlistbulk(
                fd.as_raw_fd(),
                std::ptr::from_mut(&mut attrs).cast(),
                buffer.as_mut_ptr().cast(),
                buffer.len(),
                0,
            )
        };
        if n <= 0 {
            return (n == 0 && matched == rows.len()).then_some(());
        }
        let mut bytes = &buffer[..];
        for _ in 0..n {
            let len = u32::from_ne_bytes(bytes.get(..4)?.try_into().ok()?) as usize;
            let (entry, rest) = bytes.split_at_checked(len)?;
            bytes = rest;
            // attr.h order: length, five returned bitmaps, name reference,
            // device, vnode type, two timespecs, file id and data length.
            let word = |i| Some(u32::from_ne_bytes(entry.get(i..i + 4)?.try_into().ok()?));
            let wide = |i| Some(u64::from_ne_bytes(entry.get(i..i + 8)?.try_into().ok()?));
            if word(4)? != COMMON || word(16)? != FILE || word(36)? != 1 {
                return None;
            }
            let start = 24 + word(24)? as usize;
            let name = entry
                .get(start..start + word(28)? as usize)?
                .strip_suffix(&[0])?;
            key.truncate("record/".len());
            key.push_str(std::str::from_utf8(name).ok()?);
            if !key.ends_with(".jsonl") || name.starts_with(b"._") {
                continue;
            }
            let (Some(old), _) = rows.get(&key)?.value.as_ref()? else {
                return None;
            };
            if old.identity
                != (
                    word(32)? as i32 as u64,
                    wide(72)?,
                    wide(80)?,
                    wide(56)? as i64,
                    wide(64)? as i64,
                    wide(40)? as i64,
                    wide(48)? as i64,
                )
            {
                return None;
            }
            matched += 1;
        }
    }
}

#[test]
fn bulk_stamps_agree_with_stat_and_reject_an_in_place_rewrite() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let folder = root.join(DIR).join("record");
    fs::create_dir_all(&folder).unwrap();
    for i in 0..100 {
        fs::write(folder.join(format!("{i}.jsonl")), "one").unwrap();
    }
    let mut records = Records::default();
    records.refresh(root, |_, _| ()).unwrap();
    assert!(unchanged(&folder, &records.rows).is_some());
    fs::write(folder.join("17.jsonl"), "two").unwrap();
    assert!(unchanged(&folder, &records.rows).is_none());
}
