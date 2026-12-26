use std::fs;
use std::io::Write;

use crate::support::TempDir;
use opctl::collectors::journal_tail::JournalTailer;

#[path = "support/mod.rs"]
mod support;

#[test]
fn tailer_recovers_after_truncation_and_reports_rotation() {
    let dir = TempDir::new("repro-tail-rotate");
    let log = dir.join("service.log");
    fs::write(&log, "first line\nsecond line\n").unwrap();

    let mut tailer = JournalTailer::open(&log);
    let batch = tailer.poll_lines().unwrap();
    assert_eq!(batch.lines.len(), 2);
    assert!(!batch.rotated);

    // Rotate in place: truncate and rewrite (logrotate copytruncate style).
    let mut file = fs::OpenOptions::new()
        .write(true)
        .truncate(true)
        .open(&log)
        .unwrap();
    writeln!(file, "after rotation").unwrap();
    drop(file);

    let batch = tailer.poll_lines().unwrap();
    assert!(batch.rotated, "rotation not detected after truncation");
    assert_eq!(batch.lines, vec!["after rotation".to_string()]);
}

#[test]
fn tailer_recovers_after_file_recreation() {
    let dir = TempDir::new("repro-tail-recreate");
    let log = dir.join("service.log");
    fs::write(&log, "aaaa\n").unwrap();

    let mut tailer = JournalTailer::open(&log);
    tailer.poll_lines().unwrap();
    assert!(tailer.offset() > 0);

    fs::remove_file(&log).unwrap();
    let batch = tailer.poll_lines().unwrap();
    assert!(batch.rotated, "vanished file not reported as rotation");
    assert_eq!(tailer.offset(), 0);

    fs::write(&log, "fresh line\n").unwrap();
    let batch = tailer.poll_lines().unwrap();
    assert_eq!(batch.lines, vec!["fresh line".to_string()]);
}
