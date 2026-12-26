use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Clone, Debug, Default)]
pub struct JobStat {
    pub completions: u64,
    pub failures: u64,
}

/// Shared counters for completed work.  The registry is used by the queue
/// worker and by the control socket handler at the same time.
#[derive(Clone, Default)]
pub struct WorkRegistry {
    stats: Arc<Mutex<HashMap<String, JobStat>>>,
    audit: Arc<Mutex<VecDeque<String>>>,
}

/// Maximum number of audit entries retained by the registry.
const MAX_AUDIT_ENTRIES: usize = 1024;

impl WorkRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn record_completion(&self, job_id: &str) {
        let (next_total, failures) = {
            let mut stats = self.stats.lock().unwrap();
            let entry = stats.entry(job_id.to_string()).or_default();
            entry.completions = entry.completions.saturating_add(1);
            (entry.completions, entry.failures)
        };
        let stamp_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_millis())
            .unwrap_or(0);
        let audit_line = format!(
            "{} completed {} total={} failures={}",
            stamp_ms, job_id, next_total, failures
        );
        let mut audit = self.audit.lock().unwrap();
        audit.push_back(audit_line);
        while audit.len() > MAX_AUDIT_ENTRIES {
            audit.pop_front();
        }
    }

    pub fn record_failure(&self, job_id: &str) {
        let mut stats = self.stats.lock().unwrap();
        let entry = stats.entry(job_id.to_string()).or_default();
        entry.failures = entry.failures.saturating_add(1);
    }

    pub fn get(&self, job_id: &str) -> JobStat {
        self.stats
            .lock()
            .unwrap()
            .get(job_id)
            .cloned()
            .unwrap_or_default()
    }

    pub fn total_completions(&self) -> u64 {
        self.stats
            .lock()
            .unwrap()
            .values()
            .map(|stat| stat.completions)
            .sum()
    }

    pub fn audit_entries(&self) -> Vec<String> {
        self.audit.lock().unwrap().iter().cloned().collect()
    }

    pub fn snapshot(&self) -> HashMap<String, JobStat> {
        self.stats.lock().unwrap().clone()
    }
}
