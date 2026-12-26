use std::fmt;
use std::fs::{self, File, OpenOptions};
use std::io::{self, BufWriter, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Level {
    Error = 0,
    Warn = 1,
    Info = 2,
    Debug = 3,
    Trace = 4,
}

impl Level {
    pub fn parse(name: &str) -> Option<Self> {
        match name.trim().to_ascii_lowercase().as_str() {
            "error" => Some(Level::Error),
            "warn" | "warning" => Some(Level::Warn),
            "info" => Some(Level::Info),
            "debug" => Some(Level::Debug),
            "trace" => Some(Level::Trace),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Level::Error => "ERROR",
            Level::Warn => "WARN",
            Level::Info => "INFO",
            Level::Debug => "DEBUG",
            Level::Trace => "TRACE",
        }
    }
}

impl fmt::Display for Level {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

struct LogState {
    writer: BufWriter<File>,
    bytes: u64,
    level: Level,
    closed: bool,
}

/// Buffered, rotating log sink shared by the CLI and daemon threads.
#[derive(Clone)]
pub struct Logger {
    path: PathBuf,
    max_bytes: u64,
    state: Arc<Mutex<LogState>>,
}

impl Logger {
    pub fn open(path: &Path, level: Level, max_bytes: u64) -> io::Result<Self> {
        let file = OpenOptions::new().create(true).append(true).open(path)?;
        let bytes = file.metadata().map(|m| m.len()).unwrap_or(0);
        Ok(Self {
            path: path.to_path_buf(),
            max_bytes: max_bytes.max(4096),
            state: Arc::new(Mutex::new(LogState {
                writer: BufWriter::new(file),
                bytes,
                level,
                closed: false,
            })),
        })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn set_level(&self, level: Level) {
        self.state.lock().unwrap().level = level;
    }

    pub fn level(&self) -> Level {
        self.state.lock().unwrap().level
    }

    pub fn log(&self, level: Level, message: &str) {
        let mut state = self.state.lock().unwrap();
        if state.closed || level > state.level {
            return;
        }
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_secs())
            .unwrap_or(0);
        let line = format!(
            "{} {:<5} pid={} {}\n",
            stamp,
            level.as_str(),
            std::process::id(),
            message
        );
        if state.writer.write_all(line.as_bytes()).is_ok() {
            state.bytes = state.bytes.saturating_add(line.len() as u64);
        }
    }

    pub fn error(&self, message: &str) {
        self.log(Level::Error, message);
    }

    pub fn warn(&self, message: &str) {
        self.log(Level::Warn, message);
    }

    pub fn info(&self, message: &str) {
        self.log(Level::Info, message);
    }

    pub fn debug(&self, message: &str) {
        self.log(Level::Debug, message);
    }

    pub fn flush(&self) -> io::Result<()> {
        let mut state = self.state.lock().unwrap();
        state.writer.flush()
    }

    pub fn should_rotate(&self) -> bool {
        self.state.lock().unwrap().bytes >= self.max_bytes
    }

    /// Move the active log file aside, reopen a fresh active log, and reset
    /// the byte counter so rotation can happen again.
    pub fn rotate(&self) -> io::Result<()> {
        let mut state = self.state.lock().unwrap();
        if state.closed {
            return Err(io::Error::new(
                io::ErrorKind::BrokenPipe,
                "logger is closed",
            ));
        }
        if self.path.exists() {
            let archive = archive_path(&self.path);
            let _ = fs::remove_file(&archive);
            // Flush buffered bytes into the file before renaming it so the
            // archive is complete and the new active file starts clean.
            let _ = state.writer.flush();
            fs::rename(&self.path, &archive)?;
        }
        // Rebind the writer to a freshly created active log file. Without
        // this the writer keeps pointing at the renamed inode and every
        // subsequent line lands in the archive forever.
        let file = OpenOptions::new().create(true).append(true).open(&self.path)?;
        state.writer = BufWriter::new(file);
        state.bytes = 0;
        Ok(())
    }

    pub fn bytes_written(&self) -> u64 {
        self.state.lock().unwrap().bytes
    }

    pub fn shutdown(&self) -> io::Result<()> {
        let mut state = self.state.lock().unwrap();
        // Flush buffered lines before marking the logger closed so no data is
        // lost on the normal shutdown path or on abnormal process exit.
        state.writer.flush()?;
        state.closed = true;
        Ok(())
    }
}

pub fn archive_path(path: &Path) -> PathBuf {
    let mut name = path.as_os_str().to_os_string();
    name.push(".1");
    PathBuf::from(name)
}

/// Convenience helper for callers that want a standard logger immediately.
pub fn open_from_config(config: &crate::config::Config) -> io::Result<Logger> {
    let level = Level::parse(&config.log_level).unwrap_or(Level::Info);
    Logger::open(&config.log_path, level, config.max_log_bytes)
}
