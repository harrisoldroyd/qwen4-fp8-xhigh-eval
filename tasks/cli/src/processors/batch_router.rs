//! Priority-lane job batching and deterministic exponential retry backoff.

use crate::processors::frame_codec::{Frame, FrameEncoder, FrameError, FLAG_BATCH};
use crate::queue::Job;

/// Scheduling priority assigned to a queued job payload.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum PriorityLane {
    Critical = 0,
    Normal = 1,
    Bulk = 2,
}

impl PriorityLane {
    pub fn as_str(self) -> &'static str {
        match self {
            PriorityLane::Critical => "critical",
            PriorityLane::Normal => "normal",
            PriorityLane::Bulk => "bulk",
        }
    }
}

/// Framed batch ready for relay transport.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RoutedBatch {
    pub lane: PriorityLane,
    pub job_ids: Vec<String>,
    pub frame: Frame,
    pub wire_bytes: Vec<u8>,
}

/// Deterministic exponential retry backoff policy with hash-derived jitter.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct BackoffPolicy {
    pub base_ms: u64,
    pub max_ms: u64,
    pub max_attempts: u32,
}

impl Default for BackoffPolicy {
    fn default() -> Self {
        Self {
            base_ms: 200,
            max_ms: 30_000,
            max_attempts: 5,
        }
    }
}

impl BackoffPolicy {
    /// Compute the retry delay in milliseconds for `attempt` (0-indexed) with deterministic jitter
    /// keyed by `seed_key`, returning `None` once attempts are exhausted.
    pub fn delay_ms(&self, attempt: u32, seed_key: &str) -> Option<u64> {
        if attempt >= self.max_attempts {
            return None;
        }
        let shift = attempt.min(20);
        let exp = self
            .base_ms
            .saturating_mul(1u64.checked_shl(shift).unwrap_or(u64::MAX))
            .min(self.max_ms);
        let jitter_span = (exp / 5).max(1);
        let hash = fnv1a_64(seed_key.as_bytes()) ^ u64::from(attempt);
        let jitter = hash % jitter_span;
        Some(exp.saturating_add(jitter).min(self.max_ms))
    }
}

fn fnv1a_64(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for &b in bytes {
        hash ^= u64::from(b);
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    hash
}

/// Classifies queued jobs into priority lanes and packs each lane into bounded binary frames.
pub struct BatchRouter {
    max_batch_bytes: usize,
    max_jobs_per_batch: usize,
    encoder: FrameEncoder,
}

impl BatchRouter {
    pub fn new(max_batch_bytes: usize, max_jobs_per_batch: usize) -> Self {
        let cap = max_batch_bytes.max(128);
        Self {
            max_batch_bytes: cap,
            max_jobs_per_batch: max_jobs_per_batch.max(1),
            encoder: FrameEncoder::new(cap.saturating_mul(2)),
        }
    }

    /// Classify a job payload into a priority lane based on lightweight JSON/text markers.
    pub fn classify(payload: &str) -> PriorityLane {
        if payload.contains("\"priority\":\"critical\"")
            || payload.contains("priority=critical")
            || payload.contains("\"urgent\":true")
        {
            PriorityLane::Critical
        } else if payload.contains("\"priority\":\"bulk\"") || payload.contains("priority=bulk") {
            PriorityLane::Bulk
        } else {
            PriorityLane::Normal
        }
    }

    /// Partition `jobs` by lane (Critical -> Normal -> Bulk) and pack into framed NDJSON batches.
    pub fn pack(&self, jobs: &[Job]) -> Result<Vec<RoutedBatch>, FrameError> {
        let mut critical = Vec::new();
        let mut normal = Vec::new();
        let mut bulk = Vec::new();

        for job in jobs {
            match Self::classify(&job.payload) {
                PriorityLane::Critical => critical.push(job),
                PriorityLane::Normal => normal.push(job),
                PriorityLane::Bulk => bulk.push(job),
            }
        }

        let mut batches = Vec::new();
        for (lane, lane_jobs) in [
            (PriorityLane::Critical, critical),
            (PriorityLane::Normal, normal),
            (PriorityLane::Bulk, bulk),
        ] {
            self.pack_lane(lane, &lane_jobs, &mut batches)?;
        }
        Ok(batches)
    }

    fn pack_lane(
        &self,
        lane: PriorityLane,
        jobs: &[&Job],
        out: &mut Vec<RoutedBatch>,
    ) -> Result<(), FrameError> {
        let mut current_ids: Vec<String> = Vec::new();
        let mut current_buf: Vec<u8> = Vec::new();

        for job in jobs {
            let line = format!("{}\t{}\n", job.id, job.payload.replace('\n', " "));
            let would_exceed_bytes =
                !current_buf.is_empty() && current_buf.len() + line.len() > self.max_batch_bytes;
            let would_exceed_count = current_ids.len() >= self.max_jobs_per_batch;

            if would_exceed_bytes || would_exceed_count {
                self.flush_batch(lane, &mut current_ids, &mut current_buf, out)?;
            }

            current_ids.push(job.id.clone());
            current_buf.extend_from_slice(line.as_bytes());
        }

        if !current_ids.is_empty() {
            self.flush_batch(lane, &mut current_ids, &mut current_buf, out)?;
        }
        Ok(())
    }

    fn flush_batch(
        &self,
        lane: PriorityLane,
        ids: &mut Vec<String>,
        buf: &mut Vec<u8>,
        out: &mut Vec<RoutedBatch>,
    ) -> Result<(), FrameError> {
        let payload = std::mem::take(buf);
        let job_ids = std::mem::take(ids);
        let frame = Frame::new(FLAG_BATCH, payload);
        let wire_bytes = self.encoder.encode(&frame)?;
        out.push(RoutedBatch {
            lane,
            job_ids,
            frame,
            wire_bytes,
        });
        Ok(())
    }
}
