use std::fs;
use opctl::client::log_request;
use opctl::logging::{Level, Logger};

#[test]
fn log_request_redacts_bearer_token() {
    let dir = std::env::temp_dir().join("opctl-repro-client-token");
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    let log = dir.join("opctl.log");
    let logger = Logger::open(&log, Level::Debug, 65_536).unwrap();
    log_request(&logger, "POST", "/ingest", "super-secret-token");
    logger.flush().unwrap();
    let content = fs::read_to_string(&log).unwrap();
    assert!(!content.contains("super-secret-token"), "token leaked into log: {}", content);
    assert!(content.contains("[REDACTED]"), "no redaction marker: {}", content);
    let _ = fs::remove_dir_all(&dir);
}
