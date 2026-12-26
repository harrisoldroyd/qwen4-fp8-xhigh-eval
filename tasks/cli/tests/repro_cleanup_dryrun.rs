use std::fs;
use std::time::{Duration, SystemTime};

use opctl::cleanup;

#[test]
fn dry_run_reports_without_deleting() {
    let dir = std::env::temp_dir().join("opctl-repro-cleanup-dryrun");
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    let spool = dir.join("spool");
    fs::create_dir_all(&spool).unwrap();

    let stale = spool.join("stale.job");
    fs::write(&stale, b"data").unwrap();

    // A future `now` makes the just-written file look older than the 1s
    // threshold, deterministically triggering the stale path.
    let now = SystemTime::now() + Duration::from_secs(60);
    let report = cleanup::run(&spool, 1, now, true, None).unwrap();
    assert!(
        report.would_remove.iter().any(|p| p == &stale),
        "expected stale in would_remove, got {:?}",
        report.would_remove
    );
    assert_eq!(report.removed, 0, "dry-run must not delete");
    assert!(stale.exists(), "dry-run deleted the file");

    // Non-dry-run must actually remove it.
    let report = cleanup::run(&spool, 1, now, false, None).unwrap();
    assert_eq!(report.removed, 1);
    assert!(!stale.exists(), "non-dry-run failed to delete");
    let _ = fs::remove_dir_all(&dir);
}
