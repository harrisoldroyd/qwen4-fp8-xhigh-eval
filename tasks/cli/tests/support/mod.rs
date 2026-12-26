#![allow(dead_code)]

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard};
use std::time::{SystemTime, UNIX_EPOCH};

use opctl::config::Config;

static UNIQUE: AtomicU64 = AtomicU64::new(0);
static SERIAL: Mutex<()> = Mutex::new(());

/// Serialize a test body that inspects process-wide state such as open
/// descriptors or signal dispositions.
pub fn serial() -> MutexGuard<'static, ()> {
    SERIAL
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

pub struct TempDir {
    path: PathBuf,
}

impl TempDir {
    pub fn new(label: &str) -> Self {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_nanos())
            .unwrap_or(0);
        let sequence = UNIQUE.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "opctl-eval-{}-{}-{}-{}",
            label,
            std::process::id(),
            nanos,
            sequence
        ));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).expect("create temporary directory");
        Self { path }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn join(&self, part: impl AsRef<Path>) -> PathBuf {
        self.path.join(part)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

pub fn bin() -> PathBuf {
    PathBuf::from(env!("CARGO_BIN_EXE_opctl"))
}

pub fn config_text(dir: &Path) -> String {
    format!(
        "api_url = \"http://127.0.0.1:9/ingest\"\n\
         api_token = \"unit-test-token\"\n\
         poll_interval_ms = 100\n\
         log_level = \"debug\"\n\
         log_path = \"{}\"\n\
         max_log_bytes = 4096\n\
         spool_dir = \"{}\"\n\
         socket_path = \"{}\"\n\
         pid_path = \"{}\"\n\
         max_retries = 2\n\
         cleanup_after_secs = 0\n",
        dir.join("opctl.log").display(),
        dir.join("spool").display(),
        dir.join("control.sock").display(),
        dir.join("opctl.pid").display()
    )
}

pub fn config(dir: &Path) -> Config {
    Config::parse(&config_text(dir)).expect("test config parses")
}

pub fn write_config(dir: &Path) -> PathBuf {
    let path = dir.join("opctl.toml");
    fs::write(&path, config_text(dir)).expect("write test config");
    path
}

pub fn write_stale_job(spool: &Path) {
    fs::create_dir_all(spool).expect("create spool");
    fs::write(spool.join("stale.job"), b"payload").expect("write stale job");
}
