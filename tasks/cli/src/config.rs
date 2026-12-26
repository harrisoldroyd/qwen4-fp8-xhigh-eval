use std::fs;
use std::path::{Path, PathBuf};

use crate::error::AppError;

/// Runtime configuration for the CLI and daemon.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Config {
    pub api_url: String,
    pub api_token: String,
    pub poll_interval_ms: u64,
    pub log_level: String,
    pub log_path: PathBuf,
    pub max_log_bytes: u64,
    pub spool_dir: PathBuf,
    pub socket_path: PathBuf,
    pub pid_path: PathBuf,
    pub max_retries: u32,
    pub cleanup_after_secs: u64,
    pub status_bind: String,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            api_url: "http://127.0.0.1:8477/ingest".to_string(),
            api_token: String::new(),
            poll_interval_ms: 1_000,
            log_level: "info".to_string(),
            log_path: PathBuf::from("/var/log/opctl/opctl.log"),
            max_log_bytes: 1_048_576,
            spool_dir: PathBuf::from("/var/lib/opctl/spool"),
            socket_path: PathBuf::from("/run/opctl/control.sock"),
            pid_path: PathBuf::from("/run/opctl/opctl.pid"),
            max_retries: 3,
            cleanup_after_secs: 86_400,
            status_bind: "127.0.0.1:9109".to_string(),
        }
    }
}

impl Config {
    pub fn parse(text: &str) -> Result<Self, AppError> {
        let mut config = Self::default();
        for (index, raw_line) in text.lines().enumerate() {
            let line = raw_line.trim();
            if line.is_empty() || line.starts_with('#') {
                continue;
            }
            let (key, value) = line.split_once('=').ok_or_else(|| {
                AppError::new(format!("line {}: expected key = value", index + 1))
            })?;
            let key = key.trim();
            let value = unquote(value.trim());
            match key {
                "api_url" => config.api_url = value.to_string(),
                "api_token" => config.api_token = value.to_string(),
                "poll_interval_ms" => {
                    config.poll_interval_ms = parse_u64(key, value, index)?;
                }
                "log_level" => config.log_level = value.to_string(),
                "log_path" => config.log_path = PathBuf::from(value),
                "max_log_bytes" => {
                    config.max_log_bytes = parse_u64(key, value, index)?;
                }
                "spool_dir" => config.spool_dir = PathBuf::from(value),
                "socket_path" => config.socket_path = PathBuf::from(value),
                "pid_path" => config.pid_path = PathBuf::from(value),
                "max_retries" => {
                    let parsed = parse_u64(key, value, index)?;
                    config.max_retries = u32::try_from(parsed).map_err(|_| {
                        AppError::new(format!(
                            "line {}: `{}` must fit in a 32-bit integer",
                            index + 1,
                            key
                        ))
                    })?;
                }
                "cleanup_after_secs" => {
                    config.cleanup_after_secs = parse_u64(key, value, index)?;
                }
                "status_bind" => config.status_bind = value.to_string(),
                other => {
                    return Err(AppError::new(format!(
                        "line {}: unknown configuration key `{}`",
                        index + 1,
                        other
                    )))
                }
            }
        }
        if config.poll_interval_ms == 0 {
            return Err(AppError::new("poll_interval_ms must be greater than zero"));
        }
        if config.max_log_bytes < 4096 {
            return Err(AppError::new("max_log_bytes must be at least 4096"));
        }
        Ok(config)
    }

    pub fn load(path: &Path) -> Result<Self, AppError> {
        let text = fs::read_to_string(path).map_err(|error| {
            AppError::new(format!(
                "failed to read configuration {}: {}",
                path.display(),
                error
            ))
        })?;
        Self::parse(&text).map_err(|err| err.context(format!("configuration {}", path.display())))
    }
}

fn parse_u64(key: &str, value: &str, index: usize) -> Result<u64, AppError> {
    value.parse::<u64>().map_err(|_| {
        AppError::new(format!(
            "line {}: `{}` must be a non-negative integer",
            index + 1,
            key
        ))
    })
}

fn unquote(value: &str) -> &str {
    if value.len() >= 2 {
        let bytes = value.as_bytes();
        if (bytes[0] == b'"' && bytes[value.len() - 1] == b'"')
            || (bytes[0] == b'\'' && bytes[value.len() - 1] == b'\'')
        {
            return &value[1..value.len() - 1];
        }
    }
    value
}

/// Default location for the daemon configuration file.
pub fn default_config_path() -> PathBuf {
    PathBuf::from("/etc/opctl/config.toml")
}

/// Holds the active configuration and supports an atomic-looking reload.
pub struct ConfigStore {
    path: PathBuf,
    current: Config,
}

impl ConfigStore {
    pub fn new(path: PathBuf, current: Config) -> Self {
        Self { path, current }
    }

    pub fn load(path: PathBuf) -> Result<Self, AppError> {
        let current = Config::load(&path)?;
        Ok(Self { path, current })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn current(&self) -> &Config {
        &self.current
    }

    pub fn reload(&mut self) -> Result<(), AppError> {
        let fresh = Config::load(&self.path)?;
        self.current = fresh;
        Ok(())
    }
}

pub fn level_from_name(name: &str) -> crate::logging::Level {
    crate::logging::Level::parse(name).unwrap_or(crate::logging::Level::Info)
}
