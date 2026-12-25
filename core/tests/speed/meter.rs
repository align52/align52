use std::fs::{self, File};
use std::os::unix::fs::FileExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

pub fn build(data: &Path) -> PathBuf {
    let lib = data.join("meter.dylib");
    assert!(
        Command::new("cc")
            .args([
                "-dynamiclib",
                "-Wall",
                "-Werror",
                "-O2",
                "tests/speed/meter.c",
                "-o"
            ])
            .arg(&lib)
            .status()
            .unwrap()
            .success()
    );
    lib
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Io {
    pub files: u64,
    pub dirs: u64,
    pub bytes: u64,
}
impl std::ops::Sub for Io {
    type Output = Self;
    fn sub(self, other: Self) -> Self {
        Self {
            files: self.files - other.files,
            dirs: self.dirs - other.dirs,
            bytes: self.bytes - other.bytes,
        }
    }
}
impl std::fmt::Display for Io {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        write!(f, "{}/{}/{}", self.files, self.dirs, self.bytes)
    }
}

#[derive(Default)]
pub struct Reading {
    pub main: Io,
    pub workers: Io,
    pub polls: u64,
    pub longest: Duration,
    pub heap: u64,
    pub blocks: u64,
    pub rss: u64,
    pub cuts: u64,
}
impl Reading {
    pub fn all(&self) -> Io {
        Io {
            files: self.main.files + self.workers.files,
            dirs: self.main.dirs + self.workers.dirs,
            bytes: self.main.bytes + self.workers.bytes,
        }
    }
}

pub struct Meter(File);

impl Meter {
    pub fn attach(cmd: &mut Command, lib: &Path, root: &Path, budget: usize) -> Self {
        let book = root.with_extension("counts");
        let file = File::options()
            .create_new(true)
            .read(true)
            .write(true)
            .open(&book)
            .unwrap();
        cmd.env("DYLD_INSERT_LIBRARIES", lib)
            .env("PROOF_ROOT", root)
            .env("PROOF_BOOK", book)
            .env("PROOF_BUDGET", budget.to_string());
        Self(file)
    }

    // Private MAP_SHARED book in meter.c. Read after a service round trip.
    pub fn read(&self, detail: bool) -> Reading {
        let mut bytes = [0; (8 + 4 * 128) * 8];
        self.0
            .read_exact_at(&mut bytes, 0)
            .expect("missing meter, DYLD insertion disabled?");
        let words = bytes
            .as_chunks()
            .0
            .iter()
            .map(|w| u64::from_ne_bytes(*w))
            .collect::<Vec<_>>();
        let mut sample = Reading {
            polls: words[0],
            longest: Duration::from_nanos(words[1]),
            heap: words[2],
            blocks: words[3],
            rss: words[4],
            cuts: words[5],
            ..Reading::default()
        };
        for (i, row) in words[8..].as_chunks::<4>().0.iter().enumerate() {
            if row[0] == 0 {
                continue;
            }
            let total = if i == 0 {
                &mut sample.main
            } else {
                &mut sample.workers
            };
            total.files += row[1];
            total.dirs += row[2];
            total.bytes += row[3];
            if detail && (i == 0 || row[1..] != [0; 3]) {
                eprintln!(
                    "  {} thread {} files/dirs/bytes {}/{}/{}",
                    if i == 0 { "main" } else { "worker" },
                    row[0],
                    row[1],
                    row[2],
                    row[3]
                );
            }
        }
        sample
    }

    // After an already failed giant scan, allow another short prefix so
    // both boundaries of a command (and the ten-session wave) are visible.
    pub fn renew_if_cut(&self) {
        if self.read(false).cuts != 0 {
            self.0.write_all_at(&[0; 8], 6 * 8).unwrap();
        }
    }

    pub fn reset_longest(&self) {
        self.0.write_all_at(&[0; 8], 8).unwrap();
    }
}

// Exercise the same std::fs ABI as the service. Missing interposition must
// never look like a service that did no work.
pub fn calibrate(lib: &Path, scratch: &Path) {
    let root = scratch.join("calibrate");
    fs::create_dir(&root).unwrap();
    fs::write(root.join("example"), b"proof").unwrap();
    let mut child = Command::new(std::env::current_exe().unwrap());
    child
        .args(["--ignored", "--exact", "known_io"])
        .env("SPEED_CALIBRATE", "1")
        .current_dir(&root);
    let meter = Meter::attach(&mut child, lib, &root, 10);
    let output = child.output().unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let reading = meter.read(false);
    assert_eq!(
        reading.workers,
        Io {
            files: 1,
            dirs: 1,
            bytes: 5
        }
    );
}
