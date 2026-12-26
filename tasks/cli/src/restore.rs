use std::fs;
use std::path::{Path, PathBuf};

use crate::error::AppError;

pub const SNAPSHOT_TEMP_NAME: &str = ".opctl-restore.tmp";
const HEADER: &str = "OPCTL-SNAPSHOT 1";

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SnapshotEntry {
    pub path: String,
    pub data: Vec<u8>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct RestoreReport {
    pub files: usize,
    pub bytes: u64,
}

/// Serialize entries into the line-oriented snapshot format used by the service.
pub fn encode_snapshot(entries: &[SnapshotEntry]) -> String {
    let checksum = entries_checksum(entries);
    let mut output = format!("{} {:016x}\n", HEADER, checksum);
    for entry in entries {
        output.push_str(&hex_encode(entry.path.as_bytes()));
        output.push(' ');
        output.push_str(&hex_encode(&entry.data));
        output.push('\n');
    }
    output
}

pub fn restore(
    snapshot_path: &Path,
    target: &Path,
    force: bool,
) -> Result<RestoreReport, AppError> {
    fs::create_dir_all(target).map_err(|error| {
        AppError::from_io(format!("create restore target {}", target.display()), error)
    })?;

    let temp_path = target.join(SNAPSHOT_TEMP_NAME);
    fs::copy(snapshot_path, &temp_path).map_err(|error| {
        AppError::from_io(
            format!(
                "stage snapshot {} at {}",
                snapshot_path.display(),
                temp_path.display()
            ),
            error,
        )
    })?;

    let staged = fs::read_to_string(&temp_path).map_err(|error| {
        AppError::from_io(format!("read staged snapshot {}", temp_path.display()), error)
    })?;
    let (declared, entries) = parse_snapshot(&staged)?;

    let actual = entries_checksum(&entries);
    if actual != declared {
        return Err(AppError::new(format!(
            "snapshot checksum mismatch: expected {:016x}, got {:016x}",
            declared, actual
        )));
    }

    let mut report = RestoreReport::default();
    for entry in &entries {
        validate_entry_path(&entry.path)?;
        let destination = resolve_destination(target, &entry.path)?;
        if destination.exists() && !force {
            return Err(AppError::new(format!(
                "restore target already exists: {}",
                destination.display()
            )));
        }
        verify_within_target(target, &destination)?;
        if let Some(parent) = destination.parent() {
            fs::create_dir_all(parent).map_err(|error| {
                AppError::from_io(format!("create {}", parent.display()), error)
            })?;
        }
        fs::write(&destination, &entry.data).map_err(|error| {
            AppError::from_io(format!("write {}", destination.display()), error)
        })?;
        report.files += 1;
        report.bytes = report.bytes.saturating_add(entry.data.len() as u64);
    }

    fs::remove_file(&temp_path).map_err(|error| {
        AppError::from_io(
            format!("remove restore staging {}", temp_path.display()),
            error,
        )
    })?;
    Ok(report)
}

fn validate_entry_path(raw: &str) -> Result<(), AppError> {
    if raw.is_empty() || raw.contains('\0') {
        return Err(AppError::new("snapshot entry path is invalid"));
    }
    Ok(())
}

/// Resolve a snapshot entry path against the target directory, rejecting
/// absolute paths and any path that would escape the target via `..`.
fn resolve_destination(target: &Path, raw: &str) -> Result<PathBuf, AppError> {
    let candidate = Path::new(raw);
    if candidate.is_absolute() {
        return Err(AppError::new(format!(
            "snapshot entry path is absolute: {}",
            raw
        )));
    }
    let mut resolved = target.to_path_buf();
    for component in candidate.components() {
        match component {
            std::path::Component::ParentDir => {
                return Err(AppError::new(format!(
                    "snapshot entry path escapes the target directory: {}",
                    raw
                )));
            }
            other => resolved.push(other),
        }
    }
    Ok(resolved)
}

fn verify_within_target(target: &Path, destination: &Path) -> Result<(), AppError> {
    if destination.exists() {
        let root = fs::canonicalize(target).map_err(|error| {
            AppError::from_io(format!("resolve target {}", target.display()), error)
        })?;
        let resolved = fs::canonicalize(destination).map_err(|error| {
            AppError::from_io(format!("resolve {}", destination.display()), error)
        })?;
        if !resolved.starts_with(&root) {
            return Err(AppError::new(format!(
                "restore destination escapes the target directory: {}",
                destination.display()
            )));
        }
    }
    Ok(())
}

fn parse_snapshot(raw: &str) -> Result<(u64, Vec<SnapshotEntry>), AppError> {
    let mut lines = raw.lines();
    let header = lines
        .next()
        .ok_or_else(|| AppError::new("snapshot is empty"))?;
    let mut header_parts = header.split_whitespace();
    let magic = header_parts.next().unwrap_or("");
    let version = header_parts.next().unwrap_or("");
    let checksum_text = header_parts.next().unwrap_or("");
    if magic != "OPCTL-SNAPSHOT" || version != "1" || checksum_text.is_empty() {
        return Err(AppError::new("unrecognised snapshot header"));
    }
    let declared = u64::from_str_radix(checksum_text, 16)
        .map_err(|_| AppError::new("snapshot checksum is not hexadecimal"))?;

    let mut entries = Vec::new();
    for (index, line) in lines.enumerate() {
        if line.is_empty() {
            continue;
        }
        let (path_hex, data_hex) = line
            .split_once(' ')
            .ok_or_else(|| AppError::new(format!("snapshot entry {} is malformed", index + 1)))?;
        let path_bytes = hex_decode(path_hex)?;
        let path = String::from_utf8(path_bytes).map_err(|_| {
            AppError::new(format!("snapshot entry {} has a non-UTF-8 path", index + 1))
        })?;
        let data = hex_decode(data_hex)?;
        entries.push(SnapshotEntry { path, data });
    }
    Ok((declared, entries))
}

pub fn entries_checksum(entries: &[SnapshotEntry]) -> u64 {
    let mut hash = 0xcbf29ce484222325u64;
    for entry in entries {
        fnv_update(&mut hash, entry.path.as_bytes());
        fnv_update(&mut hash, &[0]);
        fnv_update(&mut hash, &entry.data);
        fnv_update(&mut hash, &[0]);
    }
    hash
}

fn fnv_update(hash: &mut u64, bytes: &[u8]) {
    for byte in bytes {
        *hash ^= u64::from(*byte);
        *hash = hash.wrapping_mul(0x100000001b3);
    }
}

fn hex_encode(bytes: &[u8]) -> String {
    const DIGITS: &[u8; 16] = b"0123456789abcdef";
    let mut output = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        output.push(DIGITS[(byte >> 4) as usize] as char);
        output.push(DIGITS[(byte & 0x0f) as usize] as char);
    }
    output
}

fn hex_decode(input: &str) -> Result<Vec<u8>, AppError> {
    if input.len() % 2 != 0 {
        return Err(AppError::new("snapshot contains an odd-length hex field"));
    }
    let bytes = input.as_bytes();
    let mut output = Vec::with_capacity(bytes.len() / 2);
    for pair in bytes.chunks_exact(2) {
        let high =
            hex_value(pair[0]).ok_or_else(|| AppError::new("snapshot contains invalid hex"))?;
        let low =
            hex_value(pair[1]).ok_or_else(|| AppError::new("snapshot contains invalid hex"))?;
        output.push((high << 4) | low);
    }
    Ok(output)
}

fn hex_value(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}
