use std::fs;
use std::process::Command;
use std::time::{Duration, SystemTime};

use crate::support::{self, TempDir};
use opctl::cleanup;
use opctl::config::Config;
use opctl::queue::JobQueue;
use opctl::rate_limit::RateLimiter;
use opctl::restore::{encode_snapshot, restore, SnapshotEntry};

#[test]
fn configuration_parser_reads_known_keys() {
    let dir = TempDir::new("visible-config");
    let config = support::config(dir.path());
    assert_eq!(config.poll_interval_ms, 100);
    assert_eq!(config.max_retries, 2);
    assert_eq!(config.spool_dir, dir.join("spool"));
}

#[test]
fn cleanup_removes_old_spool_files() {
    let dir = TempDir::new("visible-cleanup");
    let spool = dir.join("spool");
    support::write_stale_job(&spool);
    let now = SystemTime::now() + Duration::from_secs(120);
    let report = cleanup::run(&spool, 60, now, false, None).unwrap();
    assert_eq!(report.removed, 1);
    assert!(!spool.join("stale.job").exists());
}

#[test]
fn restore_materializes_a_valid_snapshot() {
    let dir = TempDir::new("visible-restore");
    let snapshot = dir.join("snapshot.txt");
    let target = dir.join("target");
    let entries = vec![
        SnapshotEntry {
            path: "etc/service.conf".to_string(),
            data: b"mode=active\n".to_vec(),
        },
        SnapshotEntry {
            path: "var/state".to_string(),
            data: b"ready".to_vec(),
        },
    ];
    fs::write(&snapshot, encode_snapshot(&entries)).unwrap();
    let report = restore(&snapshot, &target, false).unwrap();
    assert_eq!(report.files, 2);
    assert_eq!(
        fs::read(target.join("etc/service.conf")).unwrap(),
        b"mode=active\n"
    );
}

#[test]
fn rate_limiter_enforces_capacity() {
    let mut limiter = RateLimiter::new(2, 2);
    assert!(limiter.try_acquire_at(0));
    assert!(limiter.try_acquire_at(0));
    assert!(!limiter.try_acquire_at(0));
    assert!(limiter.try_acquire_at(2_000));
}

#[test]
fn queue_preserves_enqueue_order() {
    let dir = TempDir::new("visible-queue");
    let queue = JobQueue::open(&dir.join("spool")).unwrap();
    queue.enqueue("first").unwrap();
    queue.enqueue("second").unwrap();
    let pending = queue.pending().unwrap();
    assert_eq!(pending.len(), 2);
    assert_eq!(pending[0].payload, "first");
    assert_eq!(pending[1].payload, "second");
}

#[test]
fn help_mentions_the_run_command() {
    let output = Command::new(support::bin())
        .arg("--help")
        .output()
        .expect("run opctl");
    assert!(output.status.success());
    let help = String::from_utf8_lossy(&output.stdout);
    assert!(help.contains("run"));
    assert!(help.contains("status"));
    let _ = Config::default();
}
