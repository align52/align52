//! The folder picker runs on the destination. Both calls use the native
//! filesystem, independently of how the host reached this core.
use align52_proto::{self as p, Code, Error, remote::*};
use std::{
    collections::BTreeSet,
    io,
    path::{Path, PathBuf},
};

fn invalid(message: &str) -> Error {
    Error::new(Code::Invalid, message)
}

pub(crate) fn list(args: ListFolders) -> Result<FolderPage, Error> {
    let path = args
        .path
        .map(PathBuf::from)
        .or_else(std::env::home_dir)
        .ok_or_else(|| invalid("The remote home folder is unavailable."))?;
    if !path.is_absolute() {
        return Err(invalid("The remote folder path must be absolute."));
    }
    let missing = || invalid("The remote folder could not be listed.");
    let path = path.canonicalize().map_err(|_| missing())?;
    #[cfg(windows)]
    let path = crate::terminal::folder(path);
    // Keep only the next page, even in a directory with millions of entries.
    let mut names = BTreeSet::new();
    for entry in path.read_dir().map_err(|_| missing())? {
        let entry = entry.map_err(|_| missing())?;
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        if args.cursor.as_ref().is_some_and(|after| &name <= after)
            || (names.len() == 129 && names.last().is_some_and(|last| &name >= last))
        {
            continue;
        }
        if entry.path().is_dir() {
            names.insert(name);
            if names.len() > 129 {
                names.pop_last();
            }
        }
    }
    let mut entries: Vec<FolderEntry> = Vec::new();
    let mut size = p::json_len(&path);
    let mut next = None;
    for name in names {
        let entry = FolderEntry {
            path: path.join(&name).to_string_lossy().into(),
            name,
        };
        size += p::json_len(&entry) + 1;
        if entries.len() == 128 || size > p::MAX_FRAME / 2 {
            next = entries.last().map(|e| e.name.clone());
            break;
        }
        entries.push(entry);
    }
    Ok(FolderPage {
        path: path.to_str().ok_or_else(missing)?.into(),
        entries,
        next,
    })
}

pub(crate) fn create(args: CreateFolder) -> Result<FolderEntry, Error> {
    args.validate(cfg!(windows)).map_err(invalid)?;
    let parent = Path::new(&args.path);
    if !parent.is_absolute() {
        return Err(invalid("The remote folder path must be absolute."));
    }
    let here = parent
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or(&args.path);
    let name = args.name;
    let child = parent.join(&name);
    if p::json_len(&child) > p::MAX_LINE {
        return Err(invalid("The new folder path is too long to open."));
    }
    // A single, exclusive create. Never create missing parents or accept a
    // pre-existing file, directory or symlink as the new project.
    std::fs::create_dir(&child).map_err(|error| match error.kind() {
        io::ErrorKind::AlreadyExists => {
            Error::new(Code::Conflict, format!("{name} is already in {here}"))
        }
        io::ErrorKind::PermissionDenied | io::ErrorKind::ReadOnlyFilesystem => Error::new(
            Code::Denied,
            format!("No permission to make a folder in {here}"),
        ),
        _ => Error::new(Code::Failed, format!("Could not make {name} in {here}")),
    })?;
    Ok(FolderEntry {
        name,
        path: child.to_string_lossy().into_owned(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_new_child_of_the_listed_folder_can_be_made() {
        let root = align52_test_folder::root().join("projects");
        let make = |name: &str| {
            create(CreateFolder {
                path: root.to_str().unwrap().into(),
                name: name.into(),
            })
        };
        assert!(make("missing-parent").is_err());
        assert!(!root.exists());
        std::fs::create_dir(&root).unwrap();
        for bad in ["../escape", r"..\escape", "a/b", "-p", "a\nb", "a\0b"] {
            assert_eq!(make(bad).unwrap_err().code, Code::Invalid);
        }
        let name = "Sam's $(touch marker) `touch marker`; %TEMP% & stuff";
        let made = make(name).unwrap();
        assert_eq!(Path::new(&made.path), root.join(name));
        let page = list(ListFolders {
            path: Some(root.to_str().unwrap().into()),
            cursor: None,
        })
        .unwrap();
        assert_eq!(page.entries, vec![made]);
        assert_eq!(
            make(name).unwrap_err().message,
            format!("{name} is already in projects")
        );
        std::fs::write(root.join("file"), b"keep").unwrap();
        assert_eq!(make("file").unwrap_err().code, Code::Conflict);
        assert_eq!(std::fs::read(root.join("file")).unwrap(), b"keep");
        assert_eq!(root.read_dir().unwrap().count(), 2);
    }
}
