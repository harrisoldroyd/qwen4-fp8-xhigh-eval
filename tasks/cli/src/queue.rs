use std::fs::{self, File};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::error::AppError;

static SEQUENCE: AtomicU64 = AtomicU64::new(0);

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Job {
    pub id: String,
    pub payload: String,
    pub path: PathBuf,
}

/// A directory backed FIFO used for API work items, worker leasing, and shutdown draining.
pub struct JobQueue {
    root: PathBuf,
    pending_dir: PathBuf,
    inflight_dir: PathBuf,
    done_dir: PathBuf,
    abandoned_dir: PathBuf,
}

impl JobQueue {
    pub fn open(root: &Path) -> io::Result<Self> {
        let pending_dir = root.join("pending");
        let inflight_dir = root.join("inflight");
        let done_dir = root.join("done");
        let abandoned_dir = root.join("abandoned");
        fs::create_dir_all(&pending_dir)?;
        fs::create_dir_all(&inflight_dir)?;
        fs::create_dir_all(&done_dir)?;
        fs::create_dir_all(&abandoned_dir)?;
        Ok(Self {
            root: root.to_path_buf(),
            pending_dir,
            inflight_dir,
            done_dir,
            abandoned_dir,
        })
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn enqueue(&self, payload: &str) -> io::Result<String> {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_nanos())
            .unwrap_or(0);
        let sequence = SEQUENCE.fetch_add(1, Ordering::Relaxed);
        let id = format!("job-{:020}-{:06}", nanos, sequence);
        let path = self.pending_dir.join(format!("{}.job", id));
        let mut file = File::create(&path)?;
        file.write_all(payload.as_bytes())?;
        Ok(id)
    }

    pub fn pending(&self) -> io::Result<Vec<Job>> {
        let mut jobs = Vec::new();
        for entry in fs::read_dir(&self.pending_dir)? {
            let entry = entry?;
            let path = entry.path();
            if path.extension().and_then(|value| value.to_str()) != Some("job") {
                continue;
            }
            let id = path
                .file_stem()
                .and_then(|value| value.to_str())
                .unwrap_or("unknown")
                .to_string();
            let payload = fs::read_to_string(&path)?;
            jobs.push(Job { id, payload, path });
        }
        jobs.sort_by(|left, right| left.id.cmp(&right.id));
        Ok(jobs)
    }

    pub fn pending_count(&self) -> usize {
        self.pending().map(|jobs| jobs.len()).unwrap_or(0)
    }

    pub fn complete(&self, job: &Job) -> io::Result<()> {
        let destination = self.done_dir.join(format!("{}.job", job.id));
        fs::rename(&job.path, destination)
    }

    /// Move a single rejected job out of pending/ into abandoned/.
    pub fn abandon(&self, job: &Job) -> io::Result<()> {
        let destination = self.abandoned_dir.join(format!("{}.job", job.id));
        fs::rename(&job.path, destination)
    }

    /// Claim the oldest pending job for exclusive processing by moving it into `inflight/`.
    pub fn claim_next(&self) -> io::Result<Option<Job>> {
        let mut candidates = Vec::new();
        for entry in fs::read_dir(&self.pending_dir)? {
            let entry = entry?;
            let path = entry.path();
            if path.extension().and_then(|value| value.to_str()) != Some("job") {
                continue;
            }
            let id = path
                .file_stem()
                .and_then(|value| value.to_str())
                .unwrap_or("unknown")
                .to_string();
            candidates.push((id, path));
        }
        candidates.sort_by(|left, right| left.0.cmp(&right.0));

        for (id, pending_path) in candidates {
            let inflight_path = self.inflight_dir.join(format!("{}.job", id));
            match claim_file(&pending_path, &inflight_path) {
                Ok(()) => {
                    let payload = fs::read_to_string(&inflight_path)?;
                    return Ok(Some(Job {
                        id,
                        payload,
                        path: inflight_path,
                    }));
                }
                Err(error)
                    if error.kind() == io::ErrorKind::NotFound
                        || error.kind() == io::ErrorKind::AlreadyExists =>
                {
                    continue;
                }
                Err(error) => return Err(error),
            }
        }
        Ok(None)
    }

    pub fn abandon_pending(&self) -> io::Result<usize> {
        let jobs = self.pending()?;
        let count = jobs.len();
        for job in &jobs {
            let destination = self.abandoned_dir.join(format!("{}.job", job.id));
            fs::rename(&job.path, destination)?;
        }
        Ok(count)
    }

    pub fn discard_pending(&self) -> io::Result<usize> {
        self.abandon_pending()
    }
}

fn claim_file(src: &Path, dst: &Path) -> io::Result<()> {
    // Atomically move the job out of pending/ so concurrent claimers can never
    // both win the same job. The previous exists()+copy sequence raced: two
    // workers could both pass the check and both claim the same job.
    fs::rename(src, dst)
}

pub fn open_queue(config: &crate::config::Config) -> Result<JobQueue, AppError> {
    JobQueue::open(&config.spool_dir).map_err(|error| AppError::from_io("open work queue", error))
}
