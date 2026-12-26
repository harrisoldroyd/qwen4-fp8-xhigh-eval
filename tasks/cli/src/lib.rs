//! Operator tooling for the local relay service.
//!
//! The crate is split into small modules so that the command line front end,
//! the long running daemon, and the file-backed helpers can be exercised
//! independently.  The project intentionally uses only the standard library;
//! see README.md for the consequences of that choice.

pub mod cleanup;
pub mod cli;
pub mod client;
pub mod collectors;
pub mod config;
pub mod control;
pub mod daemon;
pub mod error;
pub mod export;
pub mod logging;
pub mod processors;
pub mod queue;
pub mod rate_limit;
pub mod registry;
pub mod restore;
pub mod signals;
pub mod web;

/// Version reported by the command line interface.
pub const BUILD_CHANNEL: &str = "stable";
