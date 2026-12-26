use std::os::unix::net::UnixStream;

use opctl::control::ControlListener;

#[test]
fn close_then_drop_does_not_double_close_fd() {
    let dir = std::env::temp_dir().join("opctl-repro-control-fd");
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let sock_a = dir.join("a.sock");
    let sock_b = dir.join("b.sock");

    // Listener A: close it explicitly, then drop it. Pre-fix, Drop closes the
    // already-released fd a second time. To expose that, we immediately reuse
    // the freed fd number for listener B; if Drop closes it again, B's socket
    // dies and a connect to B fails.
    let mut listener_a = ControlListener::bind(&sock_a).unwrap();
    let fd_a = listener_a.raw_fd().expect("fd before close");
    listener_a.close().unwrap();
    assert!(!listener_a.is_open());
    assert!(listener_a.raw_fd().is_none());

    // Bind B right away so the kernel reuses the fd number just released by A.
    let listener_b = ControlListener::bind(&sock_b).unwrap();
    let fd_b = listener_b.raw_fd().expect("fd for B");

    // Drop A. If the fd is double-closed, fd_b (== fd_a after reuse) is closed.
    drop(listener_a);

    // B must still be able to serve a connection.
    let _client = UnixStream::connect(&sock_b)
        .expect("listener B socket should still be open after dropping A");

    assert!(fd_a >= 0 && fd_b >= 0);
    let _ = std::fs::remove_dir_all(&dir);
}
