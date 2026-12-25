//! The Align52 core: the one service that owns everything that is not pixels.
//!
//! It grows one module per work package of `docs/core-design.md` §14.
// Denied rather than forbidden so that the one Windows module in `sys` can
// call the system; nothing else may.
#![deny(unsafe_code)]

pub mod agents;

mod calls;
pub mod client;
mod command;
mod conn;
mod effects;
pub mod files;
mod folders;
mod handshake;
mod http;
mod isolate;
mod launch;
mod usage;

mod board_permissions;
mod config_text;
mod move_gate;
mod plan;
pub mod plan_runs;
pub mod project_guide;
#[cfg(unix)]
pub mod proxy;
mod questions;
mod records;
pub mod relocate;
#[cfg(unix)]
pub mod remote;
pub mod remote_provider;
mod remove;
pub mod roles;
pub mod route;
pub mod sandbox;
pub mod secrets;
pub mod serve;
mod shim;
mod speech;
pub mod state;
pub mod store;
pub mod stream;
mod sys;
pub use sys::Tree as ProcessTree;
mod terminal;
pub use terminal::own_command;
#[cfg(unix)]
pub mod terminal_owner;
#[cfg(unix)]
mod watch;

/// The spelling used for a fixture program's working directory.
#[cfg(feature = "fixtures")]
pub use terminal::process::folder as working_folder;

/// Git worktree operations for isolation tests.
#[cfg(feature = "fixtures")]
pub use isolate::Git as FixtureGit;

/// The test role that stands in for a program in a terminal (design §13),
/// and the lines it prints.
#[cfg(feature = "fixtures")]
pub use terminal::fixture::{fold as fixture_fold, line as fixture_line, run as fixture_terminal};
