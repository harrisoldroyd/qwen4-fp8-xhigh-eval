use std::fs;
use opctl::processors::log_filter::{format_excerpt, read_tail_window, LogFilter, LogQuery};

#[test]
fn tail_window_tolerates_split_multibyte_char() {
    let dir = std::env::temp_dir().join("opctl-repro-utf8-tail");
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    let log = dir.join("l.log");
    // Each line ends with "ééé\n" (7 bytes). A 38-byte window starts one byte
    // into the previous line's trailing "é" (a continuation byte), which the
    // old strict UTF-8 decode rejected with InvalidData.
    let line = "1700000000000 INFO  pid=1 msg=ééé\n";
    fs::write(&log, line.repeat(50)).unwrap();
    let window = read_tail_window(&log, 38).expect("tail window must decode");
    assert!(!window.is_empty(), "window should contain the tail line");
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn excerpt_truncation_is_char_safe() {
    let dir = std::env::temp_dir().join("opctl-repro-utf8-excerpt");
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    let log = dir.join("l.log");
    // Message of 100 two-byte chars; max_line_bytes=30 cuts inside a char.
    let msg = "é".repeat(100);
    fs::write(&log, format!("1700000000000 INFO  pid=1 msg={}\n", msg)).unwrap();
    let raw = read_tail_window(&log, 65_536).unwrap();
    let filter = LogFilter::new(LogQuery::new());
    let matched = filter.parse_and_filter(&raw);
    assert!(!matched.is_empty());
    // Must not panic on byte-boundary truncation inside a multi-byte char.
    let excerpt = format_excerpt(&matched, 30, 512);
    assert!(excerpt.len() <= 512);
    let _ = fs::remove_dir_all(&dir);
}
