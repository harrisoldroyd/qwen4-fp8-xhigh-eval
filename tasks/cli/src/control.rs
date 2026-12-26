use std::fs;
use std::io::{self, Read, Write};
use std::mem::ManuallyDrop;
use std::os::fd::AsRawFd;
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::time::Duration;

use crate::error::AppError;

unsafe extern "C" {
    fn close(fd: i32) -> i32;
}

/// Owned control socket listener with explicit close error reporting.
pub struct ControlListener {
    path: PathBuf,
    listener: ManuallyDrop<UnixListener>,
    closed: bool,
}

impl ControlListener {
    pub fn bind(path: &Path) -> io::Result<Self> {
        if path.exists() {
            fs::remove_file(path)?;
        }
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent)?;
            }
        }
        let listener = UnixListener::bind(path)?;
        listener.set_nonblocking(true)?;
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
        Ok(Self {
            path: path.to_path_buf(),
            listener: ManuallyDrop::new(listener),
            closed: false,
        })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn raw_fd(&self) -> Option<i32> {
        if self.closed {
            return None;
        }
        Some(self.listener.as_raw_fd())
    }

    pub fn try_accept(&self) -> io::Result<Option<UnixStream>> {
        if self.closed {
            return Ok(None);
        }
        match self.listener.accept() {
            Ok((stream, _address)) => Ok(Some(stream)),
            Err(error) if error.kind() == io::ErrorKind::WouldBlock => Ok(None),
            Err(error) => Err(error),
        }
    }

    pub fn is_open(&self) -> bool {
        !self.closed
    }

    pub fn close(&mut self) -> io::Result<()> {
        if self.closed {
            return Ok(());
        }
        let rc = unsafe { close(self.listener.as_raw_fd()) };
        self.closed = true;
        if rc == 0 {
            Ok(())
        } else {
            Err(io::Error::last_os_error())
        }
    }
}

impl Drop for ControlListener {
    fn drop(&mut self) {
        if !self.closed {
            unsafe {
                let _ = close(self.listener.as_raw_fd());
            }
        }
    }
}

pub fn read_command(stream: &mut UnixStream) -> io::Result<String> {
    // Read until the first newline (or EOF) instead of a single fixed-size
    // read, so commands longer than one buffer are not silently truncated.
    let mut buffer = Vec::new();
    let mut chunk = [0u8; 256];
    loop {
        let read_bytes = stream.read(&mut chunk)?;
        if read_bytes == 0 {
            break;
        }
        buffer.extend_from_slice(&chunk[..read_bytes]);
        if buffer.ends_with(b"\n") {
            break;
        }
    }
    let text = String::from_utf8_lossy(&buffer);
    Ok(text.lines().next().unwrap_or("").to_string())
}

pub fn request(socket_path: &Path, command: &str) -> Result<String, AppError> {
    let mut stream = UnixStream::connect(socket_path).map_err(|error| {
        AppError::from_io(
            format!("connect to control socket {}", socket_path.display()),
            error,
        )
    })?;
    stream
        .set_read_timeout(Some(Duration::from_secs(3)))
        .map_err(|error| AppError::from_io("set control read timeout", error))?;
    stream
        .set_write_timeout(Some(Duration::from_secs(3)))
        .map_err(|error| AppError::from_io("set control write timeout", error))?;
    stream
        .write_all(format!("{}\n", command).as_bytes())
        .map_err(|error| AppError::from_io("write control command", error))?;
    stream
        .flush()
        .map_err(|error| AppError::from_io("flush control command", error))?;
    let mut response = String::new();
    stream
        .read_to_string(&mut response)
        .map_err(|error| AppError::from_io("read control response", error))?;
    Ok(response)
}

pub fn serve_one(stream: &mut UnixStream, command: &str) -> io::Result<()> {
    let response = match command.trim() {
        "ping" => "pong".to_string(),
        other => format!("unknown command: {}", other),
    };
    stream.write_all(response.as_bytes())?;
    stream.flush()
}
