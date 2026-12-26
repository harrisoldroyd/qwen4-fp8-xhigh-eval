//! Diagnostics bundle exporter and configuration diff utilities.

pub mod bundle;
pub mod config_diff;

pub use bundle::{redact_secrets, BundleOptions, SupportBundle, SupportBundleBuilder};
pub use config_diff::{
    diff_config_text, render_config_toml, render_unified_diff, ConfigDiffEntry, DiffKind,
};
