use std::fs::{self, File};
use std::os::unix::fs::MetadataExt;
use std::path::Path;
use std::process::Command;

fn available(root: &Path) -> u64 {
    let output = Command::new("df").arg("-kP").arg(root).output().unwrap();
    assert!(output.status.success());
    let text = String::from_utf8(output.stdout).unwrap();
    text.lines()
        .last()
        .unwrap()
        .split_whitespace()
        .nth(3)
        .unwrap()
        .parse::<u64>()
        .unwrap()
        * 1024
}

// Same shape at every size. Independent inodes, no data extents. A wide
// directory under each branch and enough siblings for a bounded walk.
pub fn grow(root: &Path, files: usize) {
    fs::create_dir(root).unwrap();
    assert!(!root.ancestors().any(|dir| dir.join(".git").exists()));
    let start = available(root);
    assert!(
        start > 6_000_000_000,
        "df: too little free space ({start} bytes)"
    );
    let bytes = if files == 1_000_000 { 1_000_000 } else { 64 };
    let branches = [
        "src",
        ".tmp",
        "node_modules",
        "a/b/c/d/e/f/g/h/i/j/k/l/m/n/o/p",
    ];
    let mut left = files;
    for group in 0.. {
        let dir = root.join(branches[group % 4]).join(group.to_string());
        fs::create_dir_all(&dir).unwrap();
        let width = left.min((files / 4).min(1000));
        for n in 0..width {
            let file = File::create_new(dir.join(n.to_string())).unwrap();
            file.set_len(bytes).unwrap();
            if n == 0 {
                assert_eq!(file.metadata().unwrap().blocks(), 0, "need sparse files");
            }
        }
        left -= width;
        if left == 0 || group % 20 == 0 {
            let used = start.saturating_sub(available(root));
            assert!(used < 4_500_000_000, "df: stopped after {used} bytes");
            if left == 0 {
                eprintln!(
                    "{files} files, {} apparent bytes, df free space down {used} bytes",
                    bytes * files as u64
                );
                break;
            }
        }
    }
}
