//! Linux `/proc` metric collectors with deterministic parsers for offline testing.

use std::fs;
use std::path::Path;

/// Cumulative CPU jiffy counters from the aggregate `cpu` line in `/proc/stat`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct CpuTimes {
    pub user: u64,
    pub nice: u64,
    pub system: u64,
    pub idle: u64,
    pub iowait: u64,
    pub irq: u64,
    pub softirq: u64,
    pub steal: u64,
}

impl CpuTimes {
    pub fn total(&self) -> u64 {
        self.user
            .saturating_add(self.nice)
            .saturating_add(self.system)
            .saturating_add(self.idle)
            .saturating_add(self.iowait)
            .saturating_add(self.irq)
            .saturating_add(self.softirq)
            .saturating_add(self.steal)
    }

    pub fn idle_total(&self) -> u64 {
        self.idle.saturating_add(self.iowait)
    }

    pub fn busy_total(&self) -> u64 {
        self.total().saturating_sub(self.idle_total())
    }

    /// Compute CPU utilization ratios between an earlier sample and this sample.
    pub fn utilization_since(&self, previous: &CpuTimes) -> CpuUtilization {
        let delta_total = self.total().saturating_sub(previous.total());
        if delta_total == 0 {
            return CpuUtilization::default();
        }
        let denom = delta_total as f64;
        let d_user = self
            .user
            .saturating_sub(previous.user)
            .saturating_add(self.nice.saturating_sub(previous.nice));
        let d_system = self
            .system
            .saturating_sub(previous.system)
            .saturating_add(self.irq.saturating_sub(previous.irq))
            .saturating_add(self.softirq.saturating_sub(previous.softirq));
        let d_iowait = self.iowait.saturating_sub(previous.iowait);
        let d_steal = self.steal.saturating_sub(previous.steal);
        let d_busy = self.busy_total().saturating_sub(previous.busy_total());

        CpuUtilization {
            busy_ratio: (d_busy as f64 / denom).clamp(0.0, 1.0),
            user_ratio: (d_user as f64 / denom).clamp(0.0, 1.0),
            system_ratio: (d_system as f64 / denom).clamp(0.0, 1.0),
            iowait_ratio: (d_iowait as f64 / denom).clamp(0.0, 1.0),
            steal_ratio: (d_steal as f64 / denom).clamp(0.0, 1.0),
        }
    }
}

/// Normalized `[0.0, 1.0]` CPU utilization ratios across a measurement interval.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct CpuUtilization {
    pub busy_ratio: f64,
    pub user_ratio: f64,
    pub system_ratio: f64,
    pub iowait_ratio: f64,
    pub steal_ratio: f64,
}

/// Host memory metrics parsed from `/proc/meminfo` (all values in KiB).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct MemInfo {
    pub total_kb: u64,
    pub free_kb: u64,
    pub available_kb: u64,
    pub buffers_kb: u64,
    pub cached_kb: u64,
    pub swap_total_kb: u64,
    pub swap_free_kb: u64,
}

impl MemInfo {
    /// Approximate actively used memory in KiB, preferring `MemAvailable` when present.
    pub fn used_kb(&self) -> u64 {
        if self.available_kb > 0 && self.available_kb <= self.total_kb {
            self.total_kb.saturating_sub(self.available_kb)
        } else {
            let reclaimable = self
                .free_kb
                .saturating_add(self.buffers_kb)
                .saturating_add(self.cached_kb);
            self.total_kb.saturating_sub(reclaimable)
        }
    }

    pub fn used_ratio(&self) -> f64 {
        if self.total_kb == 0 {
            return 0.0;
        }
        (self.used_kb() as f64 / self.total_kb as f64).clamp(0.0, 1.0)
    }

    pub fn swap_used_kb(&self) -> u64 {
        self.swap_total_kb.saturating_sub(self.swap_free_kb)
    }
}

/// System load averages from `/proc/loadavg`.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct LoadAvg {
    pub one: f64,
    pub five: f64,
    pub fifteen: f64,
    pub running_tasks: u32,
    pub total_tasks: u32,
}

/// Per-block-device I/O counters from `/proc/diskstats`.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct DiskStat {
    pub device: String,
    pub reads_completed: u64,
    pub sectors_read: u64,
    pub read_ms: u64,
    pub writes_completed: u64,
    pub sectors_written: u64,
    pub write_ms: u64,
    pub io_in_progress: u64,
    pub io_ms: u64,
}

impl DiskStat {
    pub fn bytes_read(&self) -> u64 {
        self.sectors_read.saturating_mul(512)
    }

    pub fn bytes_written(&self) -> u64 {
        self.sectors_written.saturating_mul(512)
    }
}

/// Self-process memory and descriptor metrics from `/proc/self/status` and `/proc/self/fd`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct ProcessMemory {
    pub vm_size_kb: u64,
    pub vm_rss_kb: u64,
    pub threads: u32,
    pub open_fds: usize,
}

/// Aggregate snapshot of host and process `/proc` metrics.
#[derive(Clone, Debug, Default)]
pub struct ProcSnapshot {
    pub cpu: CpuTimes,
    pub per_core: Vec<CpuTimes>,
    pub context_switches: u64,
    pub processes_created: u64,
    pub memory: MemInfo,
    pub load: LoadAvg,
    pub disks: Vec<DiskStat>,
    pub self_mem: ProcessMemory,
}

/// Parsed fields from `/proc/stat`.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ParsedProcStat {
    pub aggregate: CpuTimes,
    pub per_core: Vec<CpuTimes>,
    pub context_switches: u64,
    pub processes_created: u64,
}

pub fn parse_proc_stat(content: &str) -> ParsedProcStat {
    let mut parsed = ParsedProcStat::default();
    for line in content.lines() {
        let mut fields = line.split_whitespace();
        let Some(label) = fields.next() else {
            continue;
        };
        if label == "cpu" {
            parsed.aggregate = parse_cpu_fields(fields);
        } else if let Some(suffix) = label.strip_prefix("cpu") {
            if !suffix.is_empty() && suffix.bytes().all(|b| b.is_ascii_digit()) {
                parsed.per_core.push(parse_cpu_fields(fields));
            }
        } else if label == "ctxt" {
            if let Some(val) = fields.next().and_then(|s| s.parse::<u64>().ok()) {
                parsed.context_switches = val;
            }
        } else if label == "processes" {
            if let Some(val) = fields.next().and_then(|s| s.parse::<u64>().ok()) {
                parsed.processes_created = val;
            }
        }
    }
    parsed
}

fn parse_cpu_fields<'a>(mut fields: impl Iterator<Item = &'a str>) -> CpuTimes {
    let mut next_u64 = || -> u64 {
        fields
            .next()
            .and_then(|s| s.parse::<u64>().ok())
            .unwrap_or(0)
    };
    CpuTimes {
        user: next_u64(),
        nice: next_u64(),
        system: next_u64(),
        idle: next_u64(),
        iowait: next_u64(),
        irq: next_u64(),
        softirq: next_u64(),
        steal: next_u64(),
    }
}

pub fn parse_proc_meminfo(content: &str) -> MemInfo {
    let mut info = MemInfo::default();
    for line in content.lines() {
        let Some((key, rest)) = line.split_once(':') else {
            continue;
        };
        let value = rest
            .split_whitespace()
            .next()
            .and_then(|s| s.parse::<u64>().ok())
            .unwrap_or(0);
        match key.trim() {
            "MemTotal" => info.total_kb = value,
            "MemFree" => info.free_kb = value,
            "MemAvailable" => info.available_kb = value,
            "Buffers" => info.buffers_kb = value,
            "Cached" => info.cached_kb = value,
            "SwapTotal" => info.swap_total_kb = value,
            "SwapFree" => info.swap_free_kb = value,
            _ => {}
        }
    }
    info
}

pub fn parse_proc_loadavg(content: &str) -> Option<LoadAvg> {
    let parts: Vec<&str> = content.split_whitespace().collect();
    if parts.len() < 4 {
        return None;
    }
    let one = parts[0].parse::<f64>().ok()?;
    let five = parts[1].parse::<f64>().ok()?;
    let fifteen = parts[2].parse::<f64>().ok()?;
    let (running_tasks, total_tasks) = match parts[3].split_once('/') {
        Some((r, t)) => (r.parse::<u32>().unwrap_or(0), t.parse::<u32>().unwrap_or(0)),
        None => (0, 0),
    };
    Some(LoadAvg {
        one,
        five,
        fifteen,
        running_tasks,
        total_tasks,
    })
}

pub fn parse_proc_diskstats(content: &str) -> Vec<DiskStat> {
    let mut stats = Vec::new();
    for line in content.lines() {
        let cols: Vec<&str> = line.split_whitespace().collect();
        if cols.len() < 14 {
            continue;
        }
        let device = cols[2];
        if device.starts_with("loop") || device.starts_with("ram") {
            continue;
        }
        let parse_col = |idx: usize| cols[idx].parse::<u64>().unwrap_or(0);
        let reads_completed = parse_col(3);
        let writes_completed = parse_col(7);
        if reads_completed == 0 && writes_completed == 0 {
            continue;
        }
        stats.push(DiskStat {
            device: device.to_string(),
            reads_completed,
            sectors_read: parse_col(5),
            read_ms: parse_col(6),
            writes_completed,
            sectors_written: parse_col(9),
            write_ms: parse_col(10),
            io_in_progress: parse_col(11),
            io_ms: parse_col(12),
        });
    }
    stats
}

pub fn parse_proc_status(content: &str) -> ProcessMemory {
    let mut mem = ProcessMemory::default();
    for line in content.lines() {
        let Some((key, rest)) = line.split_once(':') else {
            continue;
        };
        let first = rest.split_whitespace().next().unwrap_or("");
        match key.trim() {
            "VmSize" => mem.vm_size_kb = first.parse::<u64>().unwrap_or(0),
            "VmRSS" => mem.vm_rss_kb = first.parse::<u64>().unwrap_or(0),
            "Threads" => mem.threads = first.parse::<u32>().unwrap_or(0),
            _ => {}
        }
    }
    mem
}

/// Collect a live `/proc` snapshot; missing files gracefully yield default sections.
pub fn collect_proc_snapshot() -> ProcSnapshot {
    collect_proc_snapshot_from(Path::new("/proc"))
}

/// Collect `/proc` metrics from a custom root directory (useful for fixture tests).
pub fn collect_proc_snapshot_from(proc_root: &Path) -> ProcSnapshot {
    let mut snapshot = ProcSnapshot::default();

    if let Ok(stat_text) = fs::read_to_string(proc_root.join("stat")) {
        let parsed = parse_proc_stat(&stat_text);
        snapshot.cpu = parsed.aggregate;
        snapshot.per_core = parsed.per_core;
        snapshot.context_switches = parsed.context_switches;
        snapshot.processes_created = parsed.processes_created;
    }

    if let Ok(mem_text) = fs::read_to_string(proc_root.join("meminfo")) {
        snapshot.memory = parse_proc_meminfo(&mem_text);
    }

    if let Ok(load_text) = fs::read_to_string(proc_root.join("loadavg")) {
        if let Some(load) = parse_proc_loadavg(&load_text) {
            snapshot.load = load;
        }
    }

    if let Ok(disk_text) = fs::read_to_string(proc_root.join("diskstats")) {
        snapshot.disks = parse_proc_diskstats(&disk_text);
    }

    if let Ok(status_text) = fs::read_to_string(proc_root.join("self/status")) {
        snapshot.self_mem = parse_proc_status(&status_text);
    }

    if let Ok(entries) = fs::read_dir(proc_root.join("self/fd")) {
        snapshot.self_mem.open_fds = entries.filter_map(Result::ok).count();
    }

    snapshot
}
