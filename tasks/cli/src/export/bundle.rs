//! Redacted NDJSON diagnostics support bundle generator.

use std::collections::BTreeMap;
use std::fs;
use std::io;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use crate::collectors::HostTelemetrySnapshot;
use crate::config::Config;
use crate::export::config_diff;
use crate::processors::alert_rules::ActiveAlert;
use crate::processors::log_filter::{self, LogFilter, LogQuery};
use crate::processors::ring_metrics::LatencySummary;
use crate::web::{json_escape, prom_format};

/// Controls size budgets when assembling a support bundle.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct BundleOptions {
    pub log_tail_bytes: usize,
    pub max_log_line_bytes: usize,
    pub max_log_total_bytes: usize,
    pub include_metrics: bool,
}

impl Default for BundleOptions {
    fn default() -> Self {
        Self {
            log_tail_bytes: 32 * 1024,
            max_log_line_bytes: 512,
            max_log_total_bytes: 16 * 1024,
            include_metrics: true,
        }
    }
}

/// Materialized diagnostics bundle composed of named, redacted text sections.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SupportBundle {
    pub generated_at_secs: u64,
    pub version: String,
    pub sections: Vec<(String, String)>,
}

impl SupportBundle {
    pub fn section(&self, name: &str) -> Option<&str> {
        self.sections
            .iter()
            .find(|(k, _)| k == name)
            .map(|(_, v)| v.as_str())
    }

    /// Encode the bundle as newline-delimited JSON records (one metadata line + one per section).
    pub fn to_ndjson(&self) -> String {
        let mut out = String::new();
        out.push_str(&format!(
            "{{\"type\":\"meta\",\"generated_at_secs\":{},\"version\":{},\"section_count\":{}}}\n",
            self.generated_at_secs,
            json_escape(&self.version),
            self.sections.len()
        ));
        for (name, body) in &self.sections {
            out.push_str(&format!(
                "{{\"type\":\"section\",\"name\":{},\"body\":{}}}\n",
                json_escape(name),
                json_escape(body)
            ));
        }
        out
    }

    /// Atomically write the NDJSON support bundle to `dest`.
    pub fn write_ndjson(&self, dest: &Path) -> io::Result<()> {
        if let Some(parent) = dest.parent() {
            if !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent)?;
            }
        }
        let tmp = dest.with_extension("bundle.tmp");
        fs::write(&tmp, self.to_ndjson().as_bytes())?;
        fs::rename(&tmp, dest)
    }
}

/// Fluent builder for assembling redacted `SupportBundle` diagnostics archives.
pub struct SupportBundleBuilder<'a> {
    config: &'a Config,
    previous_config_text: Option<&'a str>,
    telemetry: Option<&'a HostTelemetrySnapshot>,
    latencies: BTreeMap<String, LatencySummary>,
    alerts: Vec<ActiveAlert>,
    extra_notes: Vec<(String, String)>,
    options: BundleOptions,
    run_id: String,
    uptime_secs: u64,
    config_generation: u64,
    cycles_completed: u64,
    completions_total: u64,
}

impl<'a> SupportBundleBuilder<'a> {
    pub fn new(config: &'a Config) -> Self {
        Self {
            config,
            previous_config_text: None,
            telemetry: None,
            latencies: BTreeMap::new(),
            alerts: Vec::new(),
            extra_notes: Vec::new(),
            options: BundleOptions::default(),
            run_id: "standalone".to_string(),
            uptime_secs: 0,
            config_generation: 0,
            cycles_completed: 0,
            completions_total: 0,
        }
    }

    pub fn with_options(mut self, options: BundleOptions) -> Self {
        self.options = options;
        self
    }

    pub fn with_previous_config_text(mut self, text: &'a str) -> Self {
        self.previous_config_text = Some(text);
        self
    }

    pub fn with_telemetry(mut self, telemetry: &'a HostTelemetrySnapshot) -> Self {
        self.telemetry = Some(telemetry);
        self
    }

    pub fn with_latencies(mut self, latencies: BTreeMap<String, LatencySummary>) -> Self {
        self.latencies = latencies;
        self
    }

    pub fn with_alerts(mut self, alerts: Vec<ActiveAlert>) -> Self {
        self.alerts = alerts;
        self
    }

    pub fn with_runtime_counters(
        mut self,
        run_id: impl Into<String>,
        uptime_secs: u64,
        config_generation: u64,
        cycles_completed: u64,
        completions_total: u64,
    ) -> Self {
        self.run_id = run_id.into();
        self.uptime_secs = uptime_secs;
        self.config_generation = config_generation;
        self.cycles_completed = cycles_completed;
        self.completions_total = completions_total;
        self
    }

    pub fn with_note(mut self, name: impl Into<String>, body: impl Into<String>) -> Self {
        self.extra_notes.push((name.into(), body.into()));
        self
    }

    /// Assemble the support bundle at `now`, redacting sensitive material from every text section.
    pub fn build(self, now: SystemTime) -> SupportBundle {
        let generated_at_secs = now
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);

        let mut sections = Vec::new();

        let current_toml = config_diff::render_config_toml(self.config);
        sections.push(("config".to_string(), redact_secrets(&current_toml)));

        if let Some(prev) = self.previous_config_text {
            let diff = config_diff::render_unified_diff(prev, &current_toml);
            sections.push(("config_diff".to_string(), redact_secrets(&diff)));
        }

        if let Some(telemetry) = self.telemetry {
            sections.push(("telemetry".to_string(), telemetry.summary_line()));
            if self.options.include_metrics {
                let prom = prom_format::render_daemon_metrics(
                    &self.run_id,
                    self.uptime_secs,
                    self.config_generation,
                    self.cycles_completed,
                    self.completions_total,
                    telemetry,
                    &self.latencies,
                    &self.alerts,
                );
                sections.push(("metrics".to_string(), redact_secrets(&prom)));
            }
        }

        if self.config.log_path.exists() {
            if let Ok(window) =
                log_filter::read_tail_window(&self.config.log_path, self.options.log_tail_bytes)
            {
                let filter = LogFilter::new(LogQuery::new());
                let records = filter.parse_and_filter(&window);
                let excerpt = if records.is_empty() {
                    window
                } else {
                    log_filter::format_excerpt(
                        &records,
                        self.options.max_log_line_bytes,
                        self.options.max_log_total_bytes,
                    )
                };
                sections.push(("log_excerpt".to_string(), redact_secrets(&excerpt)));
            }
        }

        if !self.alerts.is_empty() {
            let alert_lines: Vec<String> = self
                .alerts
                .iter()
                .map(|a| {
                    format!(
                        "{} severity={} state={} metric={} value={:.3} threshold={:.3}",
                        a.name,
                        a.severity.as_str(),
                        a.state.as_str(),
                        a.metric,
                        a.value,
                        a.threshold
                    )
                })
                .collect();
            sections.push(("alerts".to_string(), alert_lines.join("\n")));
        }

        for (name, body) in self.extra_notes {
            sections.push((name, redact_secrets(&body)));
        }

        SupportBundle {
            generated_at_secs,
            version: crate::cli::VERSION.to_string(),
            sections,
        }
    }
}

/// Scrub sensitive tokens from diagnostic text before exporting a support bundle.
pub fn redact_secrets(input: &str) -> String {
    let mut out_lines = Vec::new();
    for line in input.lines() {
        // Strip a leading unified-diff marker so "+api_token = ..." and
        // "-api_token = ..." are redacted like plain "api_token = ..." lines.
        let mut body = line.trim_start();
        if let Some(rest) = body.strip_prefix('+') {
            body = rest;
        } else if let Some(rest) = body.strip_prefix('-') {
            body = rest;
        }
        let redacted = if body.trim_start().starts_with("api_token") {
            if let Some(eq_idx) = line.find('=') {
                format!("{} = \"[REDACTED]\"", line[..eq_idx].trim_end())
            } else {
                line.to_string()
            }
        } else {
            redact_bearer_tokens(line)
        };
        out_lines.push(redacted);
    }
    let mut joined = out_lines.join("\n");
    if input.ends_with('\n') {
        joined.push('\n');
    }
    joined
}

fn redact_bearer_tokens(line: &str) -> String {
    let marker = "Bearer ";
    let mut result = String::with_capacity(line.len());
    let mut rest = line;
    while let Some(pos) = rest.find(marker) {
        result.push_str(&rest[..pos + marker.len()]);
        let after = &rest[pos + marker.len()..];
        let token_len = after
            .find(|c: char| c.is_whitespace())
            .unwrap_or(after.len());
        result.push_str("[REDACTED]");
        rest = &after[token_len..];
    }
    result.push_str(rest);
    result
}
