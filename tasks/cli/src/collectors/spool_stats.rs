//! Spool queue depth, byte volume, and age-histogram scanner.

use std::fs;
use std::io;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

/// Fixed age histogram buckets (in seconds) for queued spool files.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct AgeBuckets {
    pub under_10s: u64,
    pub under_60s: u64,
    pub under_300s: u64,
    pub under_3600s: u64,
    pub over_3600s: u64,
}

impl AgeBuckets {
    pub fn record(&mut self, age_secs: u64) {
        if age_secs <= 10 {
            self.under_10s += 1;
        } else if age_secs <= 60 {
            self.under_60s += 1;
        } else if age_secs <= 300 {
            self.under_300s += 1;
        } else if age_secs <= 3600 {
            self.under_3600s += 1;
        } else {
            self.over_3600s += 1;
        }
    }

    pub fn total(&self) -> u64 {
        self.under_10s + self.under_60s + self.under_300s + self.under_3600s + self.over_3600s
    }

    /// Return cumulative `(upper_bound_label, count)` buckets suitable for Prometheus histograms.
    pub fn cumulative_buckets(&self) -> [(&'static str, u64); 5] {
        let b1 = self.under_10s;
        let b2 = b1 + self.under_60s;
        let b3 = b2 + self.under_300s;
        let b4 = b3 + self.under_3600s;
        let b5 = b4 + self.over_3600s;
        [
            ("10", b1),
            ("60", b2),
            ("300", b3),
            ("3600", b4),
            ("+Inf", b5),
        ]
    }
}

/// Statistics for a single spool state subdirectory (`pending`, `inflight`, `done`, `abandoned`).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct QueueBucketStats {
    pub count: u64,
    pub total_bytes: u64,
    pub oldest_age_secs: u64,
    pub newest_age_secs: u64,
    pub age_buckets: AgeBuckets,
}

impl QueueBucketStats {
    pub fn average_bytes(&self) -> u64 {
        if self.count == 0 {
            0
        } else {
            self.total_bytes / self.count
        }
    }
}

/// Full point-in-time inventory of a `JobQueue` spool directory.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct SpoolSnapshot {
    pub pending: QueueBucketStats,
    pub inflight: QueueBucketStats,
    pub done: QueueBucketStats,
    pub abandoned: QueueBucketStats,
    pub orphan_tmp_count: u64,
    pub orphan_tmp_bytes: u64,
    pub scanned_at_secs: u64,
}

impl SpoolSnapshot {
    pub fn total_active(&self) -> u64 {
        self.pending.count.saturating_add(self.inflight.count)
    }

    pub fn total_bytes(&self) -> u64 {
        self.pending
            .total_bytes
            .saturating_add(self.inflight.total_bytes)
            .saturating_add(self.done.total_bytes)
            .saturating_add(self.abandoned.total_bytes)
            .saturating_add(self.orphan_tmp_bytes)
    }

    /// Heuristic `[0.0, 1.0]` backlog pressure score combining queue depth and oldest pending age.
    pub fn backlog_pressure(&self, soft_depth_limit: u64, soft_age_limit_secs: u64) -> f64 {
        let depth_ratio = if soft_depth_limit == 0 {
            0.0
        } else {
            (self.pending.count as f64 / soft_depth_limit as f64).min(1.0)
        };
        let age_ratio = if soft_age_limit_secs == 0 || self.pending.count == 0 {
            0.0
        } else {
            (self.pending.oldest_age_secs as f64 / soft_age_limit_secs as f64).min(1.0)
        };
        (depth_ratio * 0.6 + age_ratio * 0.4).clamp(0.0, 1.0)
    }

    pub fn has_stalled_inflight(&self, max_lease_secs: u64) -> bool {
        self.inflight.count > 0 && self.inflight.oldest_age_secs >= max_lease_secs
    }
}

/// Stateless directory scanner producing `SpoolSnapshot` reports.
pub struct SpoolScanner;

impl SpoolScanner {
    pub fn scan(spool_root: &Path, now: SystemTime) -> io::Result<SpoolSnapshot> {
        let scanned_at_secs = now
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);

        if !spool_root.exists() {
            return Ok(SpoolSnapshot {
                scanned_at_secs,
                ..SpoolSnapshot::default()
            });
        }

        let pending = scan_bucket(&spool_root.join("pending"), now)?;
        let inflight = scan_bucket(&spool_root.join("inflight"), now)?;
        let done = scan_bucket(&spool_root.join("done"), now)?;
        let abandoned = scan_bucket(&spool_root.join("abandoned"), now)?;
        let (orphan_tmp_count, orphan_tmp_bytes) = scan_orphans(spool_root)?;

        Ok(SpoolSnapshot {
            pending,
            inflight,
            done,
            abandoned,
            orphan_tmp_count,
            orphan_tmp_bytes,
            scanned_at_secs,
        })
    }
}

fn scan_bucket(dir: &Path, now: SystemTime) -> io::Result<QueueBucketStats> {
    if !dir.exists() {
        return Ok(QueueBucketStats::default());
    }
    let mut stats = QueueBucketStats::default();
    let mut min_age: Option<u64> = None;

    for entry in fs::read_dir(dir)? {
        let entry = match entry {
            Ok(e) => e,
            Err(err) if err.kind() == io::ErrorKind::NotFound => continue,
            Err(err) => return Err(err),
        };
        let path = entry.path();
        if path.extension().and_then(|s| s.to_str()) != Some("job") {
            continue;
        }
        let meta = match entry.metadata() {
            Ok(m) => m,
            Err(err) if err.kind() == io::ErrorKind::NotFound => continue,
            Err(err) => return Err(err),
        };
        if !meta.is_file() {
            continue;
        }
        let age_secs = meta
            .modified()
            .ok()
            .and_then(|modified| now.duration_since(modified).ok())
            .map(|d| d.as_secs())
            .unwrap_or(0);

        stats.count += 1;
        stats.total_bytes = stats.total_bytes.saturating_add(meta.len());
        if age_secs > stats.oldest_age_secs {
            stats.oldest_age_secs = age_secs;
        }
        min_age = Some(match min_age {
            Some(current) => current.min(age_secs),
            None => age_secs,
        });
        stats.age_buckets.record(age_secs);
    }

    stats.newest_age_secs = min_age.unwrap_or(0);
    Ok(stats)
}

fn scan_orphans(spool_root: &Path) -> io::Result<(u64, u64)> {
    let mut count = 0u64;
    let mut bytes = 0u64;
    let dirs = [
        spool_root.to_path_buf(),
        spool_root.join("pending"),
        spool_root.join("inflight"),
    ];
    for dir in &dirs {
        if !dir.exists() {
            continue;
        }
        for entry in fs::read_dir(dir)? {
            let entry = match entry {
                Ok(e) => e,
                Err(err) if err.kind() == io::ErrorKind::NotFound => continue,
                Err(err) => return Err(err),
            };
            let path = entry.path();
            if path.extension().and_then(|s| s.to_str()) != Some("tmp") {
                continue;
            }
            if let Ok(meta) = entry.metadata() {
                if meta.is_file() {
                    count += 1;
                    bytes = bytes.saturating_add(meta.len());
                }
            }
        }
    }
    Ok((count, bytes))
}
