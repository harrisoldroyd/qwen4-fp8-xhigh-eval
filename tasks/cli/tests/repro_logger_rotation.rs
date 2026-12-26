use std::fs;
use opctl::logging::{Level, Logger};

#[test]
fn rotation_rebinds_writer_and_resets_counter() {
    let dir = std::env::temp_dir().join("opctl-repro-logger-rotate");
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    let log = dir.join("opctl.log");
    // max_bytes floors at 4096 inside Logger::open.
    let logger = Logger::open(&log, Level::Info, 4096).unwrap();
    logger.info("first line before rotation");
    logger.flush().unwrap();

    // Force rotation.
    logger.rotate().unwrap();
    assert!(dir.join("opctl.log.1").exists(), "archive missing");
    assert!(log.exists(), "active log missing after rotation");
    assert_eq!(logger.bytes_written(), 0, "byte counter not reset");

    // Lines written after rotation must land in the ACTIVE file, not the archive.
    logger.info("second line after rotation");
    logger.flush().unwrap();
    let active = fs::read_to_string(&log).unwrap();
    let archive = fs::read_to_string(dir.join("opctl.log.1")).unwrap();
    assert!(active.contains("second line after rotation"), "post-rotation line missing from active log: {:?}", active);
    assert!(!archive.contains("second line after rotation"), "post-rotation line leaked into archive");
    assert!(archive.contains("first line before rotation"), "pre-rotation line missing from archive");
    assert!(logger.should_rotate() == false);
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn shutdown_flushes_buffered_lines() {
    let dir = std::env::temp_dir().join("opctl-repro-logger-shutdown");
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    let log = dir.join("opctl.log");
    let logger = Logger::open(&log, Level::Info, 65_536).unwrap();
    logger.info("buffered shutdown line");
    // No explicit flush: shutdown must flush before closing.
    logger.shutdown().unwrap();
    let content = fs::read_to_string(&log).unwrap();
    assert!(content.contains("buffered shutdown line"), "shutdown lost buffered data: {:?}", content);
    let _ = fs::remove_dir_all(&dir);
}
