//! Structured log parser, query engine, tail window reader, and bounded excerpt formatter.

use std::collections::BTreeMap;
use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom};
use std::path::Path;

use crate::logging::Level;

/// Structured representation of a single `opctl` log line.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LogRecord {
    pub timestamp: u64,
    pub level: Level,
    pub pid: u32,
    pub message: String,
    pub fields: BTreeMap<String, String>,
}

/// Counts of log records grouped by severity level.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct LevelSummary {
    pub error: u64,
    pub warn: u64,
    pub info: u64,
    pub debug: u64,
    pub trace: u64,
}

impl LevelSummary {
    pub fn total(&self) -> u64 {
        self.error + self.warn + self.info + self.debug + self.trace
    }
}

/// Parse a line produced by `Logger::log` (`<epoch> <LEVEL> pid=<pid> <message>`).
pub fn parse_log_line(line: &str) -> Option<LogRecord> {
    let trimmed = line.trim_end_matches(['\r', '\n']);
    let mut parts = trimmed.splitn(4, ' ');
    let ts_str = parts.next()?;
    let timestamp = ts_str.parse::<u64>().ok()?;

    // Level column is space-padded (`{:<5}`), so skip empty tokens until level and pid.
    let rest_after_ts = trimmed.get(ts_str.len()..)?.trim_start();
    let (level_str, rest_after_level) = rest_after_ts.split_once(' ')?;
    let level = Level::parse(level_str)?;

    let rest_after_level = rest_after_level.trim_start();
    let (pid_tok, message_part) = match rest_after_level.split_once(' ') {
        Some((p, m)) => (p, m),
        None => (rest_after_level, ""),
    };
    let pid_val = pid_tok.strip_prefix("pid=")?;
    let pid = pid_val.parse::<u32>().ok()?;

    let message = message_part.to_string();
    let fields = extract_kv_fields(&message);

    Some(LogRecord {
        timestamp,
        level,
        pid,
        message,
        fields,
    })
}

fn extract_kv_fields(message: &str) -> BTreeMap<String, String> {
    let mut map = BTreeMap::new();
    for token in message.split_whitespace() {
        if let Some((k, v)) = token.split_once('=') {
            if !k.is_empty()
                && !v.is_empty()
                && k.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
            {
                let cleaned = v.trim_matches(|c| c == ',' || c == ';' || c == '"' || c == '\'');
                if !cleaned.is_empty() {
                    map.insert(k.to_string(), cleaned.to_string());
                }
            }
        }
    }
    map
}

/// Declarative filter criteria for querying `LogRecord` collections.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct LogQuery {
    /// Remember `Level::Error < Level::Warn < Level::Info < Level::Debug < Level::Trace`.
    /// `max_verbosity` keeps records with `record.level <= max_verbosity`.
    pub max_verbosity: Option<Level>,
    pub exact_level: Option<Level>,
    pub pid: Option<u32>,
    pub contains: Option<String>,
    pub field_equals: BTreeMap<String, String>,
    pub since_ts: Option<u64>,
    pub until_ts: Option<u64>,
    pub limit: Option<usize>,
}

impl LogQuery {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn with_max_verbosity(mut self, level: Level) -> Self {
        self.max_verbosity = Some(level);
        self
    }

    pub fn with_contains(mut self, needle: impl Into<String>) -> Self {
        self.contains = Some(needle.into());
        self
    }

    pub fn with_limit(mut self, limit: usize) -> Self {
        self.limit = Some(limit);
        self
    }

    /// Parse a compact space-separated query expression such as
    /// `level>=warn pid=42 contains=heartbeat field:run=run-1 limit=50`.
    pub fn parse_expr(expr: &str) -> Result<Self, String> {
        let mut query = Self::default();
        for token in expr.split_whitespace() {
            if let Some(val) = token.strip_prefix("level>=") {
                let lvl = Level::parse(val)
                    .ok_or_else(|| format!("unknown log level `{}`", val))?;
                query.max_verbosity = Some(lvl);
            } else if let Some(val) = token.strip_prefix("level=") {
                let lvl = Level::parse(val)
                    .ok_or_else(|| format!("unknown log level `{}`", val))?;
                query.exact_level = Some(lvl);
            } else if let Some(val) = token.strip_prefix("pid=") {
                let pid = val
                    .parse::<u32>()
                    .map_err(|_| format!("invalid pid `{}`", val))?;
                query.pid = Some(pid);
            } else if let Some(val) = token.strip_prefix("contains=") {
                query.contains = Some(val.to_string());
            } else if let Some(val) = token.strip_prefix("since=") {
                let ts = val
                    .parse::<u64>()
                    .map_err(|_| format!("invalid since timestamp `{}`", val))?;
                query.since_ts = Some(ts);
            } else if let Some(val) = token.strip_prefix("until=") {
                let ts = val
                    .parse::<u64>()
                    .map_err(|_| format!("invalid until timestamp `{}`", val))?;
                query.until_ts = Some(ts);
            } else if let Some(val) = token.strip_prefix("limit=") {
                let limit = val
                    .parse::<usize>()
                    .map_err(|_| format!("invalid limit `{}`", val))?;
                query.limit = Some(limit);
            } else if let Some(rest) = token.strip_prefix("field:") {
                let (k, v) = rest
                    .split_once('=')
                    .ok_or_else(|| format!("expected field:key=value, got `{}`", token))?;
                query.field_equals.insert(k.to_string(), v.to_string());
            } else {
                return Err(format!("unrecognized query term `{}`", token));
            }
        }
        Ok(query)
    }

    pub fn matches(&self, record: &LogRecord) -> bool {
        if let Some(max_v) = self.max_verbosity {
            if record.level > max_v {
                return false;
            }
        }
        if let Some(exact) = self.exact_level {
            if record.level != exact {
                return false;
            }
        }
        if let Some(pid) = self.pid {
            if record.pid != pid {
                return false;
            }
        }
        if let Some(since) = self.since_ts {
            if record.timestamp < since {
                return false;
            }
        }
        if let Some(until) = self.until_ts {
            if record.timestamp > until {
                return false;
            }
        }
        if let Some(ref needle) = self.contains {
            if !record.message.contains(needle.as_str()) {
                return false;
            }
        }
        for (k, expected) in &self.field_equals {
            match record.fields.get(k) {
                Some(actual) if actual == expected => {}
                _ => return false,
            }
        }
        true
    }
}

/// Filter engine for querying and summarizing parsed log records.
pub struct LogFilter {
    query: LogQuery,
}

impl LogFilter {
    pub fn new(query: LogQuery) -> Self {
        Self { query }
    }

    pub fn filter(&self, records: &[LogRecord]) -> Vec<LogRecord> {
        let mut matched = Vec::new();
        for record in records {
            if self.query.matches(record) {
                matched.push(record.clone());
                if let Some(limit) = self.query.limit {
                    if matched.len() >= limit {
                        break;
                    }
                }
            }
        }
        matched
    }

    pub fn parse_and_filter(&self, text: &str) -> Vec<LogRecord> {
        let records: Vec<LogRecord> = text.lines().filter_map(parse_log_line).collect();
        self.filter(&records)
    }

    pub fn summarize(records: &[LogRecord]) -> LevelSummary {
        let mut summary = LevelSummary::default();
        for record in records {
            match record.level {
                Level::Error => summary.error += 1,
                Level::Warn => summary.warn += 1,
                Level::Info => summary.info += 1,
                Level::Debug => summary.debug += 1,
                Level::Trace => summary.trace += 1,
            }
        }
        summary
    }
}

/// Read up to the trailing `max_bytes` of a log file for diagnostics inspection.
pub fn read_tail_window(path: &Path, max_bytes: usize) -> io::Result<String> {
    if max_bytes == 0 {
        return Ok(String::new());
    }
    let mut file = File::open(path)?;
    let file_len = file.metadata()?.len();
    let window = max_bytes as u64;
    let truncated_head = file_len > window;
    if truncated_head {
        file.seek(SeekFrom::Start(file_len - window))?;
    }
    let mut buffer = Vec::new();
    file.read_to_end(&mut buffer)?;

    // The seek offset can land inside a multi-byte UTF-8 character. Drop any
    // leading continuation bytes so the window always decodes, instead of
    // failing the whole tail read with InvalidData.
    let mut start = 0usize;
    while start < buffer.len() && buffer[start] & 0xC0 == 0x80 {
        start += 1;
    }
    let text = String::from_utf8_lossy(&buffer[start..]).into_owned();

    if truncated_head {
        if let Some(pos) = text.find('\n') {
            return Ok(text[pos + 1..].to_string());
        }
    }
    Ok(text)
}

/// Format log records into a bounded diagnostic excerpt, capping each message line
/// at `max_line_bytes` and the entire rendered output at `max_total_bytes`.
pub fn format_excerpt(
    records: &[LogRecord],
    max_line_bytes: usize,
    max_total_bytes: usize,
) -> String {
    if max_line_bytes == 0 || max_total_bytes == 0 || records.is_empty() {
        return String::new();
    }

    let mut output = String::new();
    for record in records {
        let prefix = format!(
            "{} {:<5} pid={} ",
            record.timestamp,
            record.level.as_str(),
            record.pid
        );
        let msg = if record.message.len() > max_line_bytes {
            let keep = max_line_bytes.saturating_sub(3);
            format!("{}...", truncate_at_char_boundary(&record.message, keep))
        } else {
            record.message.clone()
        };

        let line = if prefix.len() + msg.len() > max_line_bytes {
            let full = format!("{}{}", prefix, msg);
            let keep = max_line_bytes.saturating_sub(3);
            format!("{}...", truncate_at_char_boundary(&full, keep))
        } else {
            format!("{}{}", prefix, msg)
        };

        if !output.is_empty() {
            output.push('\n');
        }
        output.push_str(&line);

        if output.len() >= max_total_bytes {
            let keep = truncate_at_char_boundary(&output, max_total_bytes);
            output.truncate(keep.len());
            break;
        }
    }

    output
}

/// Return the largest prefix of `text` no longer than `max_bytes` that ends on
/// a UTF-8 character boundary, so byte-count truncation never panics.
fn truncate_at_char_boundary(text: &str, max_bytes: usize) -> &str {
    if text.len() <= max_bytes {
        return text;
    }
    let mut end = max_bytes;
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    &text[..end]
}
