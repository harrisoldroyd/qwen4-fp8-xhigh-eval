//! Incremental line-oriented log journal tailer with bookmark persistence.

use std::fs::{self, File};
use std::io::{self, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

use crate::processors::log_filter::{self, LogRecord};

const DEFAULT_MAX_BATCH_LINES: usize = 512;
const READ_CHUNK_BYTES: usize = 8192;

/// Serializable cursor state for resuming log tailing across restarts.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CursorState {
    pub path: PathBuf,
    pub offset: u64,
    pub lines_read: u64,
    pub bytes_read: u64,
    pub rotations_detected: u64,
}

impl CursorState {
    pub fn new(path: PathBuf) -> Self {
        Self {
            path,
            offset: 0,
            lines_read: 0,
            bytes_read: 0,
            rotations_detected: 0,
        }
    }

    pub fn save(&self, dest: &Path) -> io::Result<()> {
        if let Some(parent) = dest.parent() {
            if !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent)?;
            }
        }
        let body = format!(
            "path={}\noffset={}\nlines_read={}\nbytes_read={}\nrotations_detected={}\n",
            self.path.display(),
            self.offset,
            self.lines_read,
            self.bytes_read,
            self.rotations_detected
        );
        let tmp = dest.with_extension("cursor.tmp");
        fs::write(&tmp, body.as_bytes())?;
        fs::rename(&tmp, dest)
    }

    pub fn load(src: &Path) -> io::Result<Self> {
        let text = fs::read_to_string(src)?;
        let mut path = PathBuf::new();
        let mut offset = 0u64;
        let mut lines_read = 0u64;
        let mut bytes_read = 0u64;
        let mut rotations_detected = 0u64;

        for line in text.lines() {
            let Some((key, value)) = line.split_once('=') else {
                continue;
            };
            match key.trim() {
                "path" => path = PathBuf::from(value.trim()),
                "offset" => offset = value.trim().parse().unwrap_or(0),
                "lines_read" => lines_read = value.trim().parse().unwrap_or(0),
                "bytes_read" => bytes_read = value.trim().parse().unwrap_or(0),
                "rotations_detected" => rotations_detected = value.trim().parse().unwrap_or(0),
                _ => {}
            }
        }

        if path.as_os_str().is_empty() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "cursor file missing log path",
            ));
        }

        Ok(Self {
            path,
            offset,
            lines_read,
            bytes_read,
            rotations_detected,
        })
    }
}

/// Output produced by a single `JournalTailer::poll_lines` call.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct TailBatch {
    pub lines: Vec<String>,
    pub bytes_consumed: u64,
    pub eof_offset: u64,
    pub rotated: bool,
}

/// Tracks read progress against an append-only log file and emits completed lines.
pub struct JournalTailer {
    path: PathBuf,
    offset: u64,
    lines_read: u64,
    bytes_read: u64,
    rotations_detected: u64,
    partial: Vec<u8>,
    max_batch_lines: usize,
}

impl JournalTailer {
    pub fn open(path: impl Into<PathBuf>) -> Self {
        Self {
            path: path.into(),
            offset: 0,
            lines_read: 0,
            bytes_read: 0,
            rotations_detected: 0,
            partial: Vec::new(),
            max_batch_lines: DEFAULT_MAX_BATCH_LINES,
        }
    }

    pub fn from_cursor(cursor: CursorState) -> Self {
        Self {
            path: cursor.path,
            offset: cursor.offset,
            lines_read: cursor.lines_read,
            bytes_read: cursor.bytes_read,
            rotations_detected: cursor.rotations_detected,
            partial: Vec::new(),
            max_batch_lines: DEFAULT_MAX_BATCH_LINES,
        }
    }

    pub fn with_max_batch_lines(mut self, max_batch_lines: usize) -> Self {
        self.max_batch_lines = max_batch_lines.max(1);
        self
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn offset(&self) -> u64 {
        self.offset
    }

    pub fn lines_read(&self) -> u64 {
        self.lines_read
    }

    pub fn rotations_detected(&self) -> u64 {
        self.rotations_detected
    }

    pub fn cursor(&self) -> CursorState {
        CursorState {
            path: self.path.clone(),
            offset: self.offset,
            lines_read: self.lines_read,
            bytes_read: self.bytes_read,
            rotations_detected: self.rotations_detected,
        }
    }

    pub fn save_cursor(&self, dest: &Path) -> io::Result<()> {
        self.cursor().save(dest)
    }

    /// Read any complete lines appended to the log file since the previous poll.
    pub fn poll_lines(&mut self) -> io::Result<TailBatch> {
        let mut file = match File::open(&self.path) {
            Ok(file) => file,
            Err(err) if err.kind() == io::ErrorKind::NotFound => {
                // The log file vanished. A fresh file may appear at the same
                // path (rotation or recreation); reset the offset so the
                // tailer does not stall forever on a stale offset.
                let rotated = self.offset != 0;
                if rotated {
                    self.offset = 0;
                    self.partial.clear();
                    self.rotations_detected = self.rotations_detected.saturating_add(1);
                }
                return Ok(TailBatch {
                    lines: Vec::new(),
                    bytes_consumed: 0,
                    eof_offset: self.offset,
                    rotated,
                });
            }
            Err(err) => return Err(err),
        };

        let len = file.metadata()?.len();
        let mut rotated_this_poll = false;
        if len < self.offset {
            // The file shrank (truncation or rotation): the saved offset is now
            // past the new end of file, which would stall the tailer forever.
            // Restart from the beginning and report a rotation.
            self.offset = 0;
            self.partial.clear();
            self.rotations_detected = self.rotations_detected.saturating_add(1);
            rotated_this_poll = true;
            file.seek(SeekFrom::Start(0))?;
        } else if len == self.offset {
            return Ok(TailBatch {
                lines: Vec::new(),
                bytes_consumed: 0,
                eof_offset: self.offset,
                rotated: false,
            });
        }

        file.seek(SeekFrom::Start(self.offset))?;

        let mut lines = Vec::new();
        let mut bytes_consumed = 0u64;
        let mut chunk = [0u8; READ_CHUNK_BYTES];

        while lines.len() < self.max_batch_lines {
            let n = file.read(&mut chunk)?;
            if n == 0 {
                break;
            }
            let mut cursor = 0usize;
            while cursor < n && lines.len() < self.max_batch_lines {
                let remaining = &chunk[cursor..n];
                if let Some(pos) = remaining.iter().position(|&b| b == b'\n') {
                    self.partial.extend_from_slice(&remaining[..pos]);
                    let mut line_bytes = std::mem::take(&mut self.partial);
                    if line_bytes.last() == Some(&b'\r') {
                        line_bytes.pop();
                    }
                    let line = String::from_utf8_lossy(&line_bytes).into_owned();
                    lines.push(line);
                    let step = (pos + 1) as u64;
                    bytes_consumed = bytes_consumed.saturating_add(step);
                    self.offset = self.offset.saturating_add(step);
                    self.bytes_read = self.bytes_read.saturating_add(step);
                    self.lines_read = self.lines_read.saturating_add(1);
                    cursor += pos + 1;
                } else {
                    self.partial.extend_from_slice(remaining);
                    let step = remaining.len() as u64;
                    bytes_consumed = bytes_consumed.saturating_add(step);
                    self.offset = self.offset.saturating_add(step);
                    self.bytes_read = self.bytes_read.saturating_add(step);
                    cursor = n;
                }
            }
            if lines.len() >= self.max_batch_lines {
                break;
            }
        }

        let rotated = rotated_this_poll;
        Ok(TailBatch {
            lines,
            bytes_consumed,
            eof_offset: self.offset,
            rotated,
        })
    }

    /// Poll newly appended lines and parse them into structured `LogRecord`s.
    pub fn poll_records(&mut self) -> io::Result<Vec<LogRecord>> {
        let batch = self.poll_lines()?;
        Ok(batch
            .lines
            .iter()
            .filter_map(|line| log_filter::parse_log_line(line))
            .collect())
    }
}
