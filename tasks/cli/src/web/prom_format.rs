//! Prometheus text exposition format (0.0.4) serializer.

use std::collections::BTreeMap;
use std::fmt::Write;

use crate::collectors::HostTelemetrySnapshot;
use crate::processors::alert_rules::ActiveAlert;
use crate::processors::ring_metrics::LatencySummary;

/// Supported Prometheus metric families.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MetricType {
    Counter,
    Gauge,
    Histogram,
    Summary,
}

impl MetricType {
    pub fn as_str(self) -> &'static str {
        match self {
            MetricType::Counter => "counter",
            MetricType::Gauge => "gauge",
            MetricType::Histogram => "histogram",
            MetricType::Summary => "summary",
        }
    }
}

/// Builder for valid Prometheus 0.0.4 text exposition documents.
#[derive(Clone, Debug, Default)]
pub struct PromEncoder {
    output: String,
}

impl PromEncoder {
    pub fn new() -> Self {
        Self {
            output: String::new(),
        }
    }

    pub fn header(&mut self, name: &str, kind: MetricType, help: &str) -> &mut Self {
        let _ = writeln!(self.output, "# HELP {} {}", name, escape_help(help));
        let _ = writeln!(self.output, "# TYPE {} {}", name, kind.as_str());
        self
    }

    pub fn sample_u64(&mut self, name: &str, labels: &[(&str, &str)], value: u64) -> &mut Self {
        self.write_metric_prefix(name, labels);
        let _ = writeln!(self.output, " {}", value);
        self
    }

    pub fn sample_f64(&mut self, name: &str, labels: &[(&str, &str)], value: f64) -> &mut Self {
        self.write_metric_prefix(name, labels);
        if value.is_nan() {
            let _ = writeln!(self.output, " NaN");
        } else if value.is_infinite() {
            if value.is_sign_positive() {
                let _ = writeln!(self.output, " +Inf");
            } else {
                let _ = writeln!(self.output, " -Inf");
            }
        } else {
            let _ = writeln!(self.output, " {:.6}", value);
        }
        self
    }

    pub fn histogram(
        &mut self,
        name: &str,
        help: &str,
        base_labels: &[(&str, &str)],
        cumulative_buckets: &[(&str, u64)],
        sum: f64,
        count: u64,
    ) -> &mut Self {
        self.header(name, MetricType::Histogram, help);
        let bucket_name = format!("{}_bucket", name);
        for &(le, bucket_count) in cumulative_buckets {
            let mut labels = Vec::with_capacity(base_labels.len() + 1);
            labels.extend_from_slice(base_labels);
            labels.push(("le", le));
            self.sample_u64(&bucket_name, &labels, bucket_count);
        }
        self.sample_f64(&format!("{}_sum", name), base_labels, sum);
        self.sample_u64(&format!("{}_count", name), base_labels, count);
        self
    }

    pub fn finish(self) -> String {
        self.output
    }

    fn write_metric_prefix(&mut self, name: &str, labels: &[(&str, &str)]) {
        self.output.push_str(name);
        if !labels.is_empty() {
            self.output.push('{');
            for (idx, &(k, v)) in labels.iter().enumerate() {
                if idx > 0 {
                    self.output.push(',');
                }
                self.output.push_str(k);
                self.output.push_str("=\"");
                self.output.push_str(&escape_label_value(v));
                self.output.push('"');
            }
            self.output.push('}');
        }
    }
}

pub fn escape_help(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for ch in text.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            other => out.push(other),
        }
    }
    out
}

pub fn escape_label_value(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for ch in text.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\n' => out.push_str("\\n"),
            other => out.push(other),
        }
    }
    out
}

/// Render all daemon, host, spool, latency, and alert telemetry into Prometheus exposition format.
pub fn render_daemon_metrics(
    run_id: &str,
    uptime_secs: u64,
    config_generation: u64,
    cycles_completed: u64,
    completions_total: u64,
    telemetry: &HostTelemetrySnapshot,
    latencies: &BTreeMap<String, LatencySummary>,
    alerts: &[ActiveAlert],
) -> String {
    let mut enc = PromEncoder::new();

    enc.header(
        "opctl_daemon_info",
        MetricType::Gauge,
        "Static daemon build and run metadata",
    );
    enc.sample_u64(
        "opctl_daemon_info",
        &[("run_id", run_id), ("version", crate::cli::VERSION)],
        1,
    );

    enc.header(
        "opctl_uptime_seconds",
        MetricType::Gauge,
        "Daemon uptime in seconds",
    );
    enc.sample_u64("opctl_uptime_seconds", &[], uptime_secs);

    enc.header(
        "opctl_config_generation",
        MetricType::Gauge,
        "Monotonic configuration reload generation",
    );
    enc.sample_u64("opctl_config_generation", &[], config_generation);

    enc.header(
        "opctl_cycles_total",
        MetricType::Counter,
        "Total completed daemon polling cycles",
    );
    enc.sample_u64("opctl_cycles_total", &[], cycles_completed);

    enc.header(
        "opctl_job_completions_total",
        MetricType::Counter,
        "Total jobs completed by the relay daemon",
    );
    enc.sample_u64("opctl_job_completions_total", &[], completions_total);

    enc.header(
        "opctl_spool_jobs",
        MetricType::Gauge,
        "Current number of spool jobs by state",
    );
    enc.sample_u64(
        "opctl_spool_jobs",
        &[("state", "pending")],
        telemetry.spool.pending.count,
    );
    enc.sample_u64(
        "opctl_spool_jobs",
        &[("state", "inflight")],
        telemetry.spool.inflight.count,
    );
    enc.sample_u64(
        "opctl_spool_jobs",
        &[("state", "done")],
        telemetry.spool.done.count,
    );
    enc.sample_u64(
        "opctl_spool_jobs",
        &[("state", "abandoned")],
        telemetry.spool.abandoned.count,
    );

    let pending_buckets = telemetry.spool.pending.age_buckets.cumulative_buckets();
    enc.histogram(
        "opctl_spool_pending_age_seconds",
        "Age distribution of pending spool jobs in seconds",
        &[],
        &pending_buckets,
        telemetry.spool.pending.oldest_age_secs as f64,
        telemetry.spool.pending.count,
    );

    enc.header(
        "opctl_host_load_average",
        MetricType::Gauge,
        "Host system load averages",
    );
    enc.sample_f64(
        "opctl_host_load_average",
        &[("window", "1m")],
        telemetry.proc_metrics.load.one,
    );
    enc.sample_f64(
        "opctl_host_load_average",
        &[("window", "5m")],
        telemetry.proc_metrics.load.five,
    );
    enc.sample_f64(
        "opctl_host_load_average",
        &[("window", "15m")],
        telemetry.proc_metrics.load.fifteen,
    );

    enc.header(
        "opctl_host_memory_used_ratio",
        MetricType::Gauge,
        "Fraction of host RAM currently used",
    );
    enc.sample_f64(
        "opctl_host_memory_used_ratio",
        &[],
        telemetry.proc_metrics.memory.used_ratio(),
    );

    enc.header(
        "opctl_tcp_sockets",
        MetricType::Gauge,
        "Observed host TCP sockets by state",
    );
    enc.sample_u64(
        "opctl_tcp_sockets",
        &[("state", "established")],
        telemetry.net_stats.tcp.established,
    );
    enc.sample_u64(
        "opctl_tcp_sockets",
        &[("state", "listen")],
        telemetry.net_stats.tcp.listen,
    );
    enc.sample_u64(
        "opctl_tcp_sockets",
        &[("state", "time_wait")],
        telemetry.net_stats.tcp.time_wait,
    );

    if !latencies.is_empty() {
        enc.header(
            "opctl_operation_latency_ms",
            MetricType::Summary,
            "Sliding-window operation latency quantiles in milliseconds",
        );
        for (op, summary) in latencies {
            enc.sample_f64(
                "opctl_operation_latency_ms",
                &[("operation", op.as_str()), ("quantile", "0.5")],
                summary.p50_ms,
            );
            enc.sample_f64(
                "opctl_operation_latency_ms",
                &[("operation", op.as_str()), ("quantile", "0.95")],
                summary.p95_ms,
            );
            enc.sample_f64(
                "opctl_operation_latency_ms",
                &[("operation", op.as_str()), ("quantile", "0.99")],
                summary.p99_ms,
            );
        }
    }

    enc.header(
        "opctl_alerts_active",
        MetricType::Gauge,
        "Active non-normal alert rules by severity",
    );
    let mut active_by_sev: BTreeMap<&'static str, u64> = BTreeMap::new();
    for alert in alerts {
        *active_by_sev.entry(alert.severity.as_str()).or_insert(0) += 1;
    }
    for sev in ["info", "warning", "critical"] {
        enc.sample_u64(
            "opctl_alerts_active",
            &[("severity", sev)],
            active_by_sev.get(sev).copied().unwrap_or(0),
        );
    }

    enc.finish()
}
