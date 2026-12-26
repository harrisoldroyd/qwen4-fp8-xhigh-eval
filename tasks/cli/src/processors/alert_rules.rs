//! Declarative threshold and hysteresis alert evaluator.

use std::collections::BTreeMap;
use std::fmt;

/// Comparison operator for a threshold rule.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Comparison {
    GreaterThan,
    GreaterOrEqual,
    LessThan,
    LessOrEqual,
}

impl Comparison {
    pub fn evaluate(self, sample: f64, threshold: f64) -> bool {
        if !sample.is_finite() || !threshold.is_finite() {
            return false;
        }
        match self {
            Comparison::GreaterThan => sample > threshold,
            Comparison::GreaterOrEqual => sample >= threshold,
            Comparison::LessThan => sample < threshold,
            Comparison::LessOrEqual => sample <= threshold,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Comparison::GreaterThan => ">",
            Comparison::GreaterOrEqual => ">=",
            Comparison::LessThan => "<",
            Comparison::LessOrEqual => "<=",
        }
    }
}

/// Alert severity level.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Severity {
    Info,
    Warning,
    Critical,
}

impl Severity {
    pub fn parse(text: &str) -> Option<Self> {
        match text.trim().to_ascii_lowercase().as_str() {
            "info" => Some(Severity::Info),
            "warn" | "warning" => Some(Severity::Warning),
            "crit" | "critical" => Some(Severity::Critical),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Severity::Info => "info",
            Severity::Warning => "warning",
            Severity::Critical => "critical",
        }
    }
}

impl fmt::Display for Severity {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// Lifecycle state of an alert rule.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AlertState {
    Normal,
    Pending,
    Firing,
}

impl AlertState {
    pub fn as_str(self) -> &'static str {
        match self {
            AlertState::Normal => "normal",
            AlertState::Pending => "pending",
            AlertState::Firing => "firing",
        }
    }
}

/// Declarative rule definition evaluated against scalar telemetry samples.
#[derive(Clone, Debug, PartialEq)]
pub struct AlertRule {
    pub name: String,
    pub metric: String,
    pub comparison: Comparison,
    pub threshold: f64,
    pub for_secs: u64,
    pub cooldown_secs: u64,
    pub severity: Severity,
    pub summary: String,
}

/// Transition emitted when a rule enters `Firing` or recovers to `Normal`.
#[derive(Clone, Debug, PartialEq)]
pub struct AlertTransition {
    pub rule_name: String,
    pub metric: String,
    pub severity: Severity,
    pub from: AlertState,
    pub to: AlertState,
    pub value: f64,
    pub threshold: f64,
    pub timestamp_secs: u64,
}

#[derive(Clone, Debug)]
struct RuleTracker {
    state: AlertState,
    breach_since: Option<u64>,
    last_fired_at: Option<u64>,
    last_value: f64,
}

impl Default for RuleTracker {
    fn default() -> Self {
        Self {
            state: AlertState::Normal,
            breach_since: None,
            last_fired_at: None,
            last_value: 0.0,
        }
    }
}

/// Active view of a rule's current evaluation state.
#[derive(Clone, Debug, PartialEq)]
pub struct ActiveAlert {
    pub name: String,
    pub metric: String,
    pub severity: Severity,
    pub state: AlertState,
    pub value: f64,
    pub threshold: f64,
    pub summary: String,
}

/// Stateful hysteresis evaluator for declarative alert rules.
#[derive(Clone, Debug, Default)]
pub struct AlertEvaluator {
    rules: Vec<AlertRule>,
    trackers: BTreeMap<String, RuleTracker>,
}

impl AlertEvaluator {
    pub fn new(rules: Vec<AlertRule>) -> Self {
        let mut evaluator = Self::default();
        evaluator.update_rules(rules);
        evaluator
    }

    /// Replace the active rule set, preserving tracker state for unchanged rule names
    /// and pruning trackers for removed rules.
    pub fn update_rules(&mut self, rules: Vec<AlertRule>) {
        let active_names: std::collections::BTreeSet<String> =
            rules.iter().map(|r| r.name.clone()).collect();
        self.trackers.retain(|name, _| active_names.contains(name));
        for rule in &rules {
            self.trackers.entry(rule.name.clone()).or_default();
        }
        self.rules = rules;
    }

    pub fn rules(&self) -> &[AlertRule] {
        &self.rules
    }

    /// Evaluate all rules at `now_secs` against the provided metric values.
    pub fn evaluate_at(
        &mut self,
        now_secs: u64,
        metrics: &BTreeMap<String, f64>,
    ) -> Vec<AlertTransition> {
        let mut transitions = Vec::new();
        for rule in &self.rules {
            let Some(&value) = metrics.get(&rule.metric) else {
                // The metric is missing from this sample set. Treat a missing
                // metric as "not breached" so a firing alert recovers instead
                // of staying stuck in Firing forever when its metric
                // disappears (e.g. the collector stopped reporting it).
                let tracker = self.trackers.entry(rule.name.clone()).or_default();
                let prev = tracker.state;
                tracker.state = AlertState::Normal;
                tracker.breach_since = None;
                if prev != AlertState::Normal {
                    transitions.push(AlertTransition {
                        rule_name: rule.name.clone(),
                        metric: rule.metric.clone(),
                        severity: rule.severity,
                        from: prev,
                        to: AlertState::Normal,
                        value: f64::NAN,
                        threshold: rule.threshold,
                        timestamp_secs: now_secs,
                    });
                }
                continue;
            };
            let tracker = self.trackers.entry(rule.name.clone()).or_default();
            tracker.last_value = value;
            let breached = rule.comparison.evaluate(value, rule.threshold);

            if breached {
                match tracker.state {
                    AlertState::Normal => {
                        let start = now_secs;
                        tracker.breach_since = Some(start);
                        if rule.for_secs == 0 {
                            let cooldown_ok = tracker
                                .last_fired_at
                                .map(|prev| now_secs.saturating_sub(prev) >= rule.cooldown_secs)
                                .unwrap_or(true);
                            if cooldown_ok {
                                tracker.state = AlertState::Firing;
                                tracker.last_fired_at = Some(now_secs);
                                transitions.push(AlertTransition {
                                    rule_name: rule.name.clone(),
                                    metric: rule.metric.clone(),
                                    severity: rule.severity,
                                    from: AlertState::Normal,
                                    to: AlertState::Firing,
                                    value,
                                    threshold: rule.threshold,
                                    timestamp_secs: now_secs,
                                });
                            } else {
                                tracker.state = AlertState::Pending;
                            }
                        } else {
                            tracker.state = AlertState::Pending;
                        }
                    }
                    AlertState::Pending => {
                        let since = *tracker.breach_since.get_or_insert(now_secs);
                        let elapsed = now_secs.saturating_sub(since);
                        let cooldown_ok = tracker
                            .last_fired_at
                            .map(|prev| now_secs.saturating_sub(prev) >= rule.cooldown_secs)
                            .unwrap_or(true);
                        if elapsed >= rule.for_secs && cooldown_ok {
                            tracker.state = AlertState::Firing;
                            tracker.last_fired_at = Some(now_secs);
                            transitions.push(AlertTransition {
                                rule_name: rule.name.clone(),
                                metric: rule.metric.clone(),
                                severity: rule.severity,
                                from: AlertState::Pending,
                                to: AlertState::Firing,
                                value,
                                threshold: rule.threshold,
                                timestamp_secs: now_secs,
                            });
                        }
                    }
                    AlertState::Firing => {}
                }
            } else {
                let prev = tracker.state;
                tracker.state = AlertState::Normal;
                tracker.breach_since = None;
                if prev == AlertState::Firing {
                    transitions.push(AlertTransition {
                        rule_name: rule.name.clone(),
                        metric: rule.metric.clone(),
                        severity: rule.severity,
                        from: AlertState::Firing,
                        to: AlertState::Normal,
                        value,
                        threshold: rule.threshold,
                        timestamp_secs: now_secs,
                    });
                }
            }
        }
        transitions
    }

    /// Return all rules currently in `Pending` or `Firing` state.
    pub fn active_alerts(&self) -> Vec<ActiveAlert> {
        let mut active = Vec::new();
        for rule in &self.rules {
            if let Some(tracker) = self.trackers.get(&rule.name) {
                if tracker.state != AlertState::Normal {
                    active.push(ActiveAlert {
                        name: rule.name.clone(),
                        metric: rule.metric.clone(),
                        severity: rule.severity,
                        state: tracker.state,
                        value: tracker.last_value,
                        threshold: rule.threshold,
                        summary: rule.summary.clone(),
                    });
                }
            }
        }
        active
    }

    pub fn firing_count(&self) -> usize {
        self.trackers
            .values()
            .filter(|t| t.state == AlertState::Firing)
            .count()
    }
}

/// Built-in default alert rules for `opctl` daemon health monitoring.
pub fn default_rules() -> Vec<AlertRule> {
    vec![
        AlertRule {
            name: "spool_backlog_high".to_string(),
            metric: "spool_pending".to_string(),
            comparison: Comparison::GreaterOrEqual,
            threshold: 100.0,
            for_secs: 30,
            cooldown_secs: 60,
            severity: Severity::Warning,
            summary: "Pending spool queue exceeded 100 jobs".to_string(),
        },
        AlertRule {
            name: "heartbeat_p99_slow".to_string(),
            metric: "heartbeat_p99_ms".to_string(),
            comparison: Comparison::GreaterThan,
            threshold: 1500.0,
            for_secs: 20,
            cooldown_secs: 60,
            severity: Severity::Warning,
            summary: "Heartbeat p99 latency exceeded 1500ms".to_string(),
        },
        AlertRule {
            name: "memory_pressure_critical".to_string(),
            metric: "host_mem_used_ratio".to_string(),
            comparison: Comparison::GreaterOrEqual,
            threshold: 0.92,
            for_secs: 60,
            cooldown_secs: 120,
            severity: Severity::Critical,
            summary: "Host memory utilization above 92%".to_string(),
        },
    ]
}

/// Parse declarative rules of the form:
/// `<name>: <metric> <op> <threshold> [for <N>s] [cooldown <N>s] [severity=<level>]`
pub fn parse_rules(spec: &str) -> Result<Vec<AlertRule>, String> {
    let mut rules = Vec::new();
    for (idx, raw) in spec.lines().enumerate() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let (name_part, rest) = line
            .split_once(':')
            .ok_or_else(|| format!("line {}: expected `<name>: <rule>`", idx + 1))?;
        let name = name_part.trim().to_string();
        if name.is_empty() {
            return Err(format!("line {}: empty rule name", idx + 1));
        }
        let tokens: Vec<&str> = rest.split_whitespace().collect();
        if tokens.len() < 3 {
            return Err(format!(
                "line {}: expected `<metric> <op> <threshold>`",
                idx + 1
            ));
        }
        let metric = tokens[0].to_string();
        let comparison = match tokens[1] {
            ">" => Comparison::GreaterThan,
            ">=" => Comparison::GreaterOrEqual,
            "<" => Comparison::LessThan,
            "<=" => Comparison::LessOrEqual,
            other => return Err(format!("line {}: invalid operator `{}`", idx + 1, other)),
        };
        let threshold = tokens[2]
            .parse::<f64>()
            .map_err(|_| format!("line {}: invalid threshold `{}`", idx + 1, tokens[2]))?;

        let mut for_secs = 0u64;
        let mut cooldown_secs = 0u64;
        let mut severity = Severity::Warning;
        let mut i = 3;
        while i < tokens.len() {
            match tokens[i] {
                "for" => {
                    i += 1;
                    let dur = tokens
                        .get(i)
                        .ok_or_else(|| format!("line {}: missing duration after `for`", idx + 1))?;
                    for_secs = parse_duration_secs(dur)
                        .ok_or_else(|| format!("line {}: invalid duration `{}`", idx + 1, dur))?;
                }
                "cooldown" => {
                    i += 1;
                    let dur = tokens.get(i).ok_or_else(|| {
                        format!("line {}: missing duration after `cooldown`", idx + 1)
                    })?;
                    cooldown_secs = parse_duration_secs(dur)
                        .ok_or_else(|| format!("line {}: invalid duration `{}`", idx + 1, dur))?;
                }
                other if other.starts_with("severity=") => {
                    let level = &other["severity=".len()..];
                    severity = Severity::parse(level)
                        .ok_or_else(|| format!("line {}: unknown severity `{}`", idx + 1, level))?;
                }
                other => {
                    return Err(format!(
                        "line {}: unexpected rule token `{}`",
                        idx + 1,
                        other
                    ));
                }
            }
            i += 1;
        }

        let summary = format!("{} {} {}", metric, comparison.as_str(), threshold);
        rules.push(AlertRule {
            name,
            metric,
            comparison,
            threshold,
            for_secs,
            cooldown_secs,
            severity,
            summary,
        });
    }
    Ok(rules)
}

fn parse_duration_secs(text: &str) -> Option<u64> {
    if let Some(s) = text.strip_suffix('s') {
        s.parse::<u64>().ok()
    } else if let Some(m) = text.strip_suffix('m') {
        m.parse::<u64>().ok().map(|v| v.saturating_mul(60))
    } else {
        text.parse::<u64>().ok()
    }
}
