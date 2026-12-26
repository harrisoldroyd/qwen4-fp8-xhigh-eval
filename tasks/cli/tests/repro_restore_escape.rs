use std::fs;

use opctl::restore;

#[test]
fn absolute_entry_path_is_rejected() {
    let dir = std::env::temp_dir().join("opctl-repro-restore-absolute");
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    let snap = dir.join("snap.opctl");
    let target = dir.join("target");
    fs::create_dir_all(&target).unwrap();

    let entries = vec![restore::SnapshotEntry {
        path: "/tmp/opctl-repro-restore-escape-pwned.txt".to_string(),
        data: b"pwned".to_vec(),
    }];
    // Build a valid snapshot with the crate's own encoder (checksum included).
    let blob = restore::encode_snapshot(&entries);
    fs::write(&snap, blob).unwrap();

    let err = restore::restore(&snap, &target, false).unwrap_err();
    let msg = format!("{}", err);
    assert!(msg.contains("absolute") || msg.contains("escape"), "unexpected error: {msg}");
    assert!(!std::path::Path::new("/tmp/opctl-repro-restore-escape-pwned.txt").exists());
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn dotdot_entry_path_is_rejected() {
    let dir = std::env::temp_dir().join("opctl-repro-restore-dotdot");
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    let snap = dir.join("snap.opctl");
    let target = dir.join("target");
    fs::create_dir_all(&target).unwrap();

    let entries = vec![restore::SnapshotEntry {
        path: "../escaped.txt".to_string(),
        data: b"escaped".to_vec(),
    }];
    let blob = restore::encode_snapshot(&entries);
    fs::write(&snap, blob).unwrap();

    let err = restore::restore(&snap, &target, false).unwrap_err();
    let msg = format!("{}", err);
    assert!(msg.contains("escape"), "unexpected error: {msg}");
    assert!(!dir.join("escaped.txt").exists());
    let _ = fs::remove_dir_all(&dir);
}
