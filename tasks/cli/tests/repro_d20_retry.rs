use std::fs;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::thread;

use opctl::client::ApiClient;
use opctl::config::Config;
use opctl::daemon::Runtime;
use opctl::queue::JobQueue;

/// A minimal API server that always answers 500.
fn spawn_rejecting_server() -> (u16, thread::JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let handle = thread::spawn(move || {
        for stream in listener.incoming() {
            let mut stream = match stream {
                Ok(s) => s,
                Err(_) => break,
            };
            let mut buf = [0u8; 4096];
            let _ = stream.read(&mut buf);
            let body = "rejected";
            let response = format!(
                "HTTP/1.1 500 Internal Server Error\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            let _ = stream.write_all(response.as_bytes());
            let _ = stream.flush();
        }
    });
    (port, handle)
}

#[test]
fn rejected_jobs_stop_being_retried_after_max_retries() {
    let dir = std::env::temp_dir().join("opctl-repro-d20");
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    let spool = dir.join("spool");
    let log_path = dir.join("opctl.log");

    let (port, server) = spawn_rejecting_server();
    let config = Config {
        api_url: format!("http://127.0.0.1:{}/ingest", port),
        api_token: "t".to_string(),
        poll_interval_ms: 50,
        log_level: "debug".to_string(),
        log_path: log_path.clone(),
        max_log_bytes: 65_536,
        spool_dir: spool.clone(),
        socket_path: dir.join("control.sock"),
        pid_path: dir.join("opctl.pid"),
        max_retries: 2,
        cleanup_after_secs: 0,
        // Bind to an ephemeral port so parallel test runs do not collide.
        status_bind: "127.0.0.1:0".to_string(),
    };

    let queue = JobQueue::open(&spool).unwrap();
    queue.enqueue("do-work").unwrap();

    // Drive run_cycle directly. The job is rejected with 500 every cycle.
    let mut runtime = Runtime::start(config).unwrap();
    let mut client = ApiClient::from_config(runtime.config());
    for _ in 0..6 {
        let _ = runtime.run_cycle(&mut client);
    }
    let _ = server;
    // Flush buffered log lines so the assertion sees every rejection.
    runtime.logger().flush().unwrap();

    // After max_retries attempts the job must not keep being re-offered every
    // cycle forever. The old code left it pending and logged a warning each
    // cycle indefinitely. The daemon enqueues a fresh heartbeat job each cycle,
    // so count rejections for the ORIGINAL "do-work" job only (the first job id
    // seen in the log).
    let log = fs::read_to_string(&log_path).unwrap_or_default();
    let first_job = log
        .lines()
        .filter_map(|line| line.split("heartbeat ").nth(1)?.split(' ').next())
        .next()
        .unwrap_or("");
    assert!(!first_job.is_empty(), "no heartbeat jobs logged");
    let orig_rejects = log.matches(&format!("{} rejected", first_job)).count();
    assert!(
        orig_rejects <= 2,
        "original job retried beyond max_retries=2: {} rejections",
        orig_rejects
    );
    let _ = fs::remove_dir_all(&dir);
}
