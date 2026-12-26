//! Structured configuration rendering and unified diff generation for reload auditing.

use std::collections::BTreeMap;

use crate::config::Config;

/// Kind of change observed for a single configuration key.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DiffKind {
    Added,
    Removed,
    Modified,
    Unchanged,
}

/// Difference for one configuration key between two snapshots.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ConfigDiffEntry {
    pub key: String,
    pub kind: DiffKind,
    pub before: Option<String>,
    pub after: Option<String>,
}

/// Serialize a `Config` into canonical key-value TOML lines.
pub fn render_config_toml(config: &Config) -> String {
    format!(
        "api_url = \"{}\"\n\
         api_token = \"{}\"\n\
         poll_interval_ms = {}\n\
         log_level = \"{}\"\n\
         log_path = \"{}\"\n\
         max_log_bytes = {}\n\
         spool_dir = \"{}\"\n\
         socket_path = \"{}\"\n\
         pid_path = \"{}\"\n\
         max_retries = {}\n\
         cleanup_after_secs = {}\n",
        escape_toml_basic(&config.api_url),
        escape_toml_basic(&config.api_token),
        config.poll_interval_ms,
        escape_toml_basic(&config.log_level),
        escape_toml_basic(&config.log_path.display().to_string()),
        config.max_log_bytes,
        escape_toml_basic(&config.spool_dir.display().to_string()),
        escape_toml_basic(&config.socket_path.display().to_string()),
        escape_toml_basic(&config.pid_path.display().to_string()),
        config.max_retries,
        config.cleanup_after_secs
    )
}

fn escape_toml_basic(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for ch in value.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            other => out.push(other),
        }
    }
    out
}

/// Parse key-value configuration text into an ordered map preserving raw right-hand values.
pub fn parse_raw_kv(text: &str) -> BTreeMap<String, String> {
    let mut map = BTreeMap::new();
    for raw_line in text.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if let Some((k, v)) = line.split_once('=') {
            let key = k.trim();
            if !key.is_empty() {
                map.insert(key.to_string(), v.trim().to_string());
            }
        }
    }
    map
}

/// Compute a sorted list of key-level changes between two configuration texts.
pub fn diff_config_text(before: &str, after: &str) -> Vec<ConfigDiffEntry> {
    let old_map = parse_raw_kv(before);
    let new_map = parse_raw_kv(after);

    let mut keys: Vec<&String> = old_map.keys().chain(new_map.keys()).collect();
    keys.sort();
    keys.dedup();

    let mut entries = Vec::with_capacity(keys.len());
    for key in keys {
        match (old_map.get(key), new_map.get(key)) {
            (None, Some(after_val)) => entries.push(ConfigDiffEntry {
                key: key.clone(),
                kind: DiffKind::Added,
                before: None,
                after: Some(after_val.clone()),
            }),
            (Some(before_val), None) => entries.push(ConfigDiffEntry {
                key: key.clone(),
                kind: DiffKind::Removed,
                before: Some(before_val.clone()),
                after: None,
            }),
            (Some(before_val), Some(after_val)) if before_val != after_val => {
                entries.push(ConfigDiffEntry {
                    key: key.clone(),
                    kind: DiffKind::Modified,
                    before: Some(before_val.clone()),
                    after: Some(after_val.clone()),
                });
            }
            (Some(before_val), Some(after_val)) => entries.push(ConfigDiffEntry {
                key: key.clone(),
                kind: DiffKind::Unchanged,
                before: Some(before_val.clone()),
                after: Some(after_val.clone()),
            }),
            (None, None) => {}
        }
    }
    entries
}

/// Render a human-readable unified diff between two configuration texts.
pub fn render_unified_diff(before: &str, after: &str) -> String {
    let entries = diff_config_text(before, after);
    let mut lines = Vec::new();
    lines.push("--- previous".to_string());
    lines.push("+++ current".to_string());
    for entry in entries {
        match entry.kind {
            DiffKind::Added => {
                if let Some(val) = entry.after {
                    lines.push(format!("+{} = {}", entry.key, val));
                }
            }
            DiffKind::Removed => {
                if let Some(val) = entry.before {
                    lines.push(format!("-{} = {}", entry.key, val));
                }
            }
            DiffKind::Modified => {
                if let Some(val) = entry.before {
                    lines.push(format!("-{} = {}", entry.key, val));
                }
                if let Some(val) = entry.after {
                    lines.push(format!("+{} = {}", entry.key, val));
                }
            }
            DiffKind::Unchanged => {
                if let Some(val) = entry.after {
                    lines.push(format!(" {} = {}", entry.key, val));
                }
            }
        }
    }
    lines.join("\n")
}

/// Count how many keys were added, removed, or modified.
pub fn count_changes(entries: &[ConfigDiffEntry]) -> usize {
    entries
        .iter()
        .filter(|e| e.kind != DiffKind::Unchanged)
        .count()
}
