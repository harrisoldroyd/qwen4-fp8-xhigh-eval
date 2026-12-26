use opctl::config::Config;

#[test]
fn max_retries_overflow_is_rejected() {
    let base = "api_url = \"http://x/\"\napi_token = \"t\"\npoll_interval_ms = 100\nlog_level = \"info\"\nlog_path = \"/tmp/l\"\nmax_log_bytes = 4096\nspool_dir = \"/tmp/s\"\nsocket_path = \"/tmp/c.sock\"\npid_path = \"/tmp/p.pid\"\ncleanup_after_secs = 0\n";
    // 2^32 + 3 truncated to u32 by the old parser; must now be rejected.
    let text = format!("{}max_retries = 4294967299\n", base);
    let err = Config::parse(&text).unwrap_err();
    let msg = format!("{}", err);
    assert!(msg.contains("32-bit"), "unexpected error: {msg}");
    // Exactly u32::MAX is still accepted.
    let text = format!("{}max_retries = 4294967295\n", base);
    let config = Config::parse(&text).unwrap();
    assert_eq!(config.max_retries, u32::MAX);
}
