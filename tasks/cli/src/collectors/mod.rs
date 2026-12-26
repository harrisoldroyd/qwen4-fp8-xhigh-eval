//! Telemetry collectors for host metrics, network counters, spool queues, and log journals.

pub mod journal_tail;
pub mod net_stats;
pub mod proc_metrics;
pub mod spool_stats;

use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

pub use journal_tail::{CursorState, JournalTailer, TailBatch};
pub use net_stats::{InterfaceCounters, InterfaceDelta, NetSnapshot, TcpStateSummary};
pub use proc_metrics::{CpuTimes, CpuUtilization, DiskStat, LoadAvg, MemInfo, ProcSnapshot, ProcessMemory};
pub use spool_stats::{AgeBuckets, QueueBucketStats, SpoolScanner, SpoolSnapshot};

/// Combined telemetry snapshot gathered across all collectors at a point in time.
#[derive(Clone, Debug)]
pub struct HostTelemetrySnapshot {
    pub collected_at_ms: u64,
    pub proc_metrics: ProcSnapshot,
    pub net_stats: NetSnapshot,
    pub spool: SpoolSnapshot,
}

impl HostTelemetrySnapshot {
    /// Produce a concise single-line summary suitable for CLI status output.
    pub fn summary_line(&self) -> String {
        format!(
            "load={:.2},{:.2},{:.2} mem_used={:.1}% tcp_est={} spool_pending={} spool_inflight={} spool_done={}",
            self.proc_metrics.load.one,
            self.proc_metrics.load.five,
            self.proc_metrics.load.fifteen,
            self.proc_metrics.memory.used_ratio() * 100.0,
            self.net_stats.tcp.established,
            self.spool.pending.count,
            self.spool.inflight.count,
            self.spool.done.count,
        )
    }
}

/// Collect a point-in-time snapshot from host procfs interfaces and the spool directory.
pub fn collect_host_snapshot(spool_dir: &Path, now: SystemTime) -> HostTelemetrySnapshot {
    let collected_at_ms = now
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let proc_metrics = proc_metrics::collect_proc_snapshot();
    let net_stats = net_stats::collect_net_snapshot();
    let spool = SpoolScanner::scan(spool_dir, now).unwrap_or_default();
    HostTelemetrySnapshot {
        collected_at_ms,
        proc_metrics,
        net_stats,
        spool,
    }
}
