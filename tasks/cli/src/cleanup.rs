use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use crate::error::AppError;
use crate::logging::Logger;

#[derive(Clone, Debug, Default)]
pub struct CleanupReport {
    pub scanned: usize,
    pub removed: usize,
    pub would_remove: Vec<PathBuf>,
}

/// Remove stale spool files left behind by interrupted work.
pub fn run(
    spool_dir: &Path,
    older_than_secs: u64,
    now: SystemTime,
    dry_run: bool,
    logger: Option<&Logger>,
) -> Result<CleanupReport, AppError> {
    let mut report = CleanupReport::default();
    let entries = match fs::read_dir(spool_dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            if let Some(logger) = logger {
                logger.debug(&format!(
                    "cleanup skipped missing spool {}",
                    spool_dir.display()
                ));
            }
            return Ok(report);
        }
        Err(error) => {
            return Err(AppError::from_io(
                format!("scan spool directory {}", spool_dir.display()),
                error,
            ));
        }
    };

    let threshold = Duration::from_secs(older_than_secs);
    for entry in entries {
        let entry = entry.map_err(|error| AppError::from_io("read spool entry", error))?;
        let path = entry.path();
        let metadata = entry
            .metadata()
            .map_err(|error| AppError::from_io(format!("stat {}", path.display()), error))?;
        if !metadata.is_file() {
            continue;
        }
        let extension = path.extension().and_then(|value| value.to_str());
        if extension != Some("job") && extension != Some("tmp") {
            continue;
        }
        report.scanned += 1;
        let modified = metadata.modified().unwrap_or(SystemTime::UNIX_EPOCH);
        let age = now.duration_since(modified).unwrap_or_default();
        if let Some(logger) = logger {
            logger.debug(&format!(
                "cleanup candidate {} age={}s dry_run={}",
                path.display(),
                age.as_secs(),
                dry_run
            ));
        }
        if age > threshold {
            if dry_run {
                report.would_remove.push(path);
            } else {
                if let Some(logger) = logger {
                    logger.debug(&format!("cleanup removing {}", path.display()));
                }
                fs::remove_file(&path)
                    .map_err(|error| AppError::from_io(format!("remove {}", path.display()), error))?;
                report.removed += 1;
            }
        }
    }
    Ok(report)
}

/// Compact form used by the CLI when no logger has been opened.
pub fn run_quiet(
    spool_dir: &Path,
    older_than_secs: u64,
    dry_run: bool,
) -> Result<CleanupReport, AppError> {
    run(spool_dir, older_than_secs, SystemTime::now(), dry_run, None)
}
