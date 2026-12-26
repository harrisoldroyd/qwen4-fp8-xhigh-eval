use std::fs;
use opctl::config::ConfigStore;

#[test]
fn reload_picks_up_all_fields() {
    let dir = std::env::temp_dir().join("opctl-repro-configstore");
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    let path = dir.join("opctl.toml");
    fs::write(
        &path,
        "api_url = \"http://a/\"\napi_token = \"t1\"\npoll_interval_ms = 100\nlog_level = \"info\"\nlog_path = \"/tmp/l1\"\nmax_log_bytes = 4096\nspool_dir = \"/tmp/s1\"\nsocket_path = \"/tmp/c1.sock\"\npid_path = \"/tmp/p1.pid\"\nmax_retries = 1\ncleanup_after_secs = 0\n",
    )
    .unwrap();
    let mut store = ConfigStore::load(path.clone()).unwrap();
    assert_eq!(store.current().poll_interval_ms, 100);

    fs::write(
        &path,
        "api_url = \"http://b/\"\napi_token = \"t2\"\npoll_interval_ms = 250\nlog_level = \"debug\"\nlog_path = \"/tmp/l2\"\nmax_log_bytes = 8192\nspool_dir = \"/tmp/s2\"\nsocket_path = \"/tmp/c2.sock\"\npid_path = \"/tmp/p2.pid\"\nmax_retries = 3\ncleanup_after_secs = 60\n",
    )
    .unwrap();
    store.reload().unwrap();
    let current = store.current();
    assert_eq!(current.api_url, "http://b/");
    assert_eq!(current.api_token, "t2");
    // Old behavior dropped every non-token field on reload.
    assert_eq!(current.poll_interval_ms, 250, "poll_interval_ms not reloaded");
    assert_eq!(current.log_level, "debug", "log_level not reloaded");
    assert_eq!(current.max_retries, 3, "max_retries not reloaded");
    assert_eq!(current.cleanup_after_secs, 60, "cleanup_after_secs not reloaded");
    assert_eq!(current.spool_dir, std::path::PathBuf::from("/tmp/s2"));
    let _ = fs::remove_dir_all(&dir);
}
