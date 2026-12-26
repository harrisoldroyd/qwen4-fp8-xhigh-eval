use std::fs;
use std::io::{Read, Write};
use std::net::TcpStream;
use std::thread;
use std::time::Duration;

use opctl::config::Config;
use opctl::daemon::Runtime;

#[test]
fn daemon_serves_embedded_status_server() {
    let dir = std::env::temp_dir().join("opctl-repro-status-server");
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();

    // Bind an ephemeral port first to learn a free address, then hand it to
    // the daemon config.
    let probe = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = probe.local_addr().unwrap();
    drop(probe);

    let config = Config {
        status_bind: addr.to_string(),
        spool_dir: dir.join("spool"),
        socket_path: dir.join("control.sock"),
        pid_path: dir.join("opctl.pid"),
        log_path: dir.join("opctl.log"),
        ..Default::default()
    };
    let mut runtime = Runtime::start(config).unwrap();

    // The status server listener is non-blocking and only serviced when the
    // daemon loop polls it. Connect, then drive polls until the response is
    // complete.
    let mut stream = TcpStream::connect(addr).expect("status server should be listening");
    stream
        .set_read_timeout(Some(Duration::from_secs(2)))
        .unwrap();
    stream
        .write_all(b"GET /healthz HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n")
        .unwrap();
    stream.flush().unwrap();

    let mut response = String::new();
    for _ in 0..50 {
        runtime.poll_status_server().unwrap();
        let mut buf = [0u8; 4096];
        match stream.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => {
                response.push_str(&String::from_utf8_lossy(&buf[..n]));
                if response.starts_with("HTTP/1.1 200") && response.contains("\r\n\r\n") {
                    // Headers complete; keep reading body until EOF.
                }
            }
            Err(err) if err.kind() == std::io::ErrorKind::WouldBlock => {
                thread::sleep(Duration::from_millis(20));
            }
            Err(err) => panic!("read error: {}", err),
        }
        if response.ends_with('}') || response.contains("ok") {
            // Try to drain remaining body.
            let mut buf = [0u8; 4096];
            while let Ok(n) = stream.read(&mut buf) {
                if n == 0 {
                    break;
                }
                response.push_str(&String::from_utf8_lossy(&buf[..n]));
            }
            break;
        }
    }
    assert!(
        response.starts_with("HTTP/1.1 200"),
        "expected 200 from /healthz, got: {}",
        &response[..response.len().min(80)]
    );

    // /metrics must expose Prometheus text.
    let mut stream = TcpStream::connect(addr).unwrap();
    stream
        .write_all(b"GET /metrics HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n")
        .unwrap();
    stream.flush().unwrap();
    let mut response = String::new();
    for _ in 0..50 {
        runtime.poll_status_server().unwrap();
        let mut buf = [0u8; 4096];
        match stream.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => response.push_str(&String::from_utf8_lossy(&buf[..n])),
            Err(err) if err.kind() == std::io::ErrorKind::WouldBlock => {
                thread::sleep(Duration::from_millis(20));
            }
            Err(err) => panic!("read error: {}", err),
        }
        if response.contains("opctl_") {
            break;
        }
    }
    assert!(response.starts_with("HTTP/1.1 200"), "expected 200 from /metrics");
    assert!(
        response.contains("opctl_"),
        "metrics body missing opctl metrics: {}",
        &response[..response.len().min(200)]
    );

    let _ = fs::remove_dir_all(&dir);
}
