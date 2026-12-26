use std::io::Write;
use std::os::unix::net::UnixStream;

use opctl::control;

#[test]
fn read_command_handles_long_commands() {
    let dir = std::env::temp_dir().join("opctl-repro-control-cmd");
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let sock = dir.join("control.sock");
    let listener = control::ControlListener::bind(&sock).unwrap();

    let (mut client, server) = UnixStream::pair().unwrap();
    // A command longer than the old 256-byte read buffer, but within a
    // realistic control command size.
    let long = format!("set_note {}\n", "x".repeat(400));
    client.write_all(long.as_bytes()).unwrap();
    client.flush().unwrap();
    drop(client);

    let mut server = server;
    let command = control::read_command(&mut server).unwrap();
    // The full command must survive, not be truncated at 255 bytes.
    assert_eq!(command.len(), "set_note ".len() + 400, "command truncated: len={}", command.len());
    assert!(command.starts_with("set_note "));
    assert!(command.ends_with(&"x".repeat(10)));
    drop(listener);
    let _ = std::fs::remove_dir_all(&dir);
}
