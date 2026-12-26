//! Fixed-capacity sliding-window latency aggregator and percentile estimator.

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

/// Summary statistics derived from a sliding window of latency observations (in milliseconds).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct LatencySummary {
    pub count: u64,
    pub window_len: usize,
    pub min_ms: f64,
    pub max_ms: f64,
    pub mean_ms: f64,
    pub ewma_ms: f64,
    pub stddev_ms: f64,
    pub p50_ms: f64,
    pub p90_ms: f64,
    pub p95_ms: f64,
    pub p99_ms: f64,
}

/// Bounded circular buffer tracking recent observations alongside lifetime counters.
#[derive(Clone, Debug)]
pub struct RingHistogram {
    samples: Vec<f64>,
    capacity: usize,
    next_index: usize,
    total_count: u64,
    total_sum: f64,
    lifetime_min: f64,
    lifetime_max: f64,
    ewma: f64,
    ewma_alpha: f64,
}

impl RingHistogram {
    pub fn new(capacity: usize) -> Self {
        Self::with_alpha(capacity, 0.2)
    }

    pub fn with_alpha(capacity: usize, ewma_alpha: f64) -> Self {
        Self {
            samples: Vec::with_capacity(capacity.max(1)),
            capacity: capacity.max(1),
            next_index: 0,
            total_count: 0,
            total_sum: 0.0,
            lifetime_min: f64::INFINITY,
            lifetime_max: f64::NEG_INFINITY,
            ewma: 0.0,
            ewma_alpha: ewma_alpha.clamp(0.01, 1.0),
        }
    }

    /// Record a single latency observation in milliseconds. Non-finite or negative values are ignored.
    pub fn record(&mut self, value_ms: f64) {
        if !value_ms.is_finite() || value_ms < 0.0 {
            return;
        }
        if self.samples.len() < self.capacity {
            self.samples.push(value_ms);
        } else {
            self.samples[self.next_index] = value_ms;
        }
        self.next_index = (self.next_index + 1) % self.capacity;

        if self.total_count == 0 {
            self.ewma = value_ms;
        } else {
            self.ewma = self.ewma_alpha * value_ms + (1.0 - self.ewma_alpha) * self.ewma;
        }
        self.total_count = self.total_count.saturating_add(1);
        self.total_sum += value_ms;
        if value_ms < self.lifetime_min {
            self.lifetime_min = value_ms;
        }
        if value_ms > self.lifetime_max {
            self.lifetime_max = value_ms;
        }
    }

    pub fn count(&self) -> u64 {
        self.total_count
    }

    pub fn window_len(&self) -> usize {
        self.samples.len()
    }

    pub fn capacity(&self) -> usize {
        self.capacity
    }

    pub fn clear(&mut self) {
        self.samples.clear();
        self.next_index = 0;
        self.total_count = 0;
        self.total_sum = 0.0;
        self.lifetime_min = f64::INFINITY;
        self.lifetime_max = f64::NEG_INFINITY;
        self.ewma = 0.0;
    }

    /// Compute an interpolated percentile in `[0.0, 1.0]` over the current sliding window.
    pub fn percentile(&self, quantile: f64) -> f64 {
        if self.samples.is_empty() {
            return 0.0;
        }
        let mut sorted = self.samples.clone();
        sorted.sort_by(|a, b| a.total_cmp(b));
        percentile_sorted(&sorted, quantile)
    }

    /// Compute a full statistical snapshot over the current window.
    pub fn snapshot(&self) -> LatencySummary {
        if self.samples.is_empty() {
            return LatencySummary::default();
        }
        let mut sorted = self.samples.clone();
        sorted.sort_by(|a, b| a.total_cmp(b));

        let n = sorted.len() as f64;
        let window_sum: f64 = sorted.iter().copied().sum();
        let mean = window_sum / n;
        let variance = sorted
            .iter()
            .map(|v| {
                let diff = *v - mean;
                diff * diff
            })
            .sum::<f64>()
            / n;

        LatencySummary {
            count: self.total_count,
            window_len: sorted.len(),
            min_ms: sorted[0],
            max_ms: sorted[sorted.len() - 1],
            mean_ms: mean,
            ewma_ms: self.ewma,
            stddev_ms: variance.sqrt(),
            p50_ms: percentile_sorted(&sorted, 0.50),
            p90_ms: percentile_sorted(&sorted, 0.90),
            p95_ms: percentile_sorted(&sorted, 0.95),
            p99_ms: percentile_sorted(&sorted, 0.99),
        }
    }

    /// Return lifetime average across all recorded samples (not only the current window).
    pub fn lifetime_mean_ms(&self) -> f64 {
        if self.total_count == 0 {
            0.0
        } else {
            self.total_sum / self.total_count as f64
        }
    }

    /// Return `(min, max)` observed over the lifetime of this histogram, or `(0.0, 0.0)` if empty.
    pub fn lifetime_bounds_ms(&self) -> (f64, f64) {
        if self.total_count == 0 {
            (0.0, 0.0)
        } else {
            (self.lifetime_min, self.lifetime_max)
        }
    }
}

fn percentile_sorted(sorted: &[f64], quantile: f64) -> f64 {
    if sorted.is_empty() {
        return 0.0;
    }
    if sorted.len() == 1 {
        return sorted[0];
    }
    let q = quantile.clamp(0.0, 1.0);
    let rank = q * (sorted.len() - 1) as f64;
    let lower = rank.floor() as usize;
    let upper = rank.ceil() as usize;
    if lower == upper {
        sorted[lower]
    } else {
        let weight = rank - lower as f64;
        sorted[lower] * (1.0 - weight) + sorted[upper] * weight
    }
}

/// Thread-safe registry of named `RingHistogram` latency trackers.
#[derive(Clone)]
pub struct MetricsRegistry {
    default_capacity: usize,
    series: Arc<Mutex<BTreeMap<String, RingHistogram>>>,
}

impl Default for MetricsRegistry {
    fn default() -> Self {
        Self::new(256)
    }
}

impl MetricsRegistry {
    pub fn new(default_capacity: usize) -> Self {
        Self {
            default_capacity: default_capacity.max(16),
            series: Arc::new(Mutex::new(BTreeMap::new())),
        }
    }

    pub fn record(&self, metric: &str, value_ms: f64) {
        let mut guard = self.series.lock().unwrap();
        let entry = guard
            .entry(metric.to_string())
            .or_insert_with(|| RingHistogram::new(self.default_capacity));
        entry.record(value_ms);
    }

    pub fn snapshot_metric(&self, metric: &str) -> Option<LatencySummary> {
        let guard = self.series.lock().unwrap();
        guard.get(metric).map(RingHistogram::snapshot)
    }

    pub fn snapshot_all(&self) -> BTreeMap<String, LatencySummary> {
        let guard = self.series.lock().unwrap();
        guard
            .iter()
            .map(|(k, v)| (k.clone(), v.snapshot()))
            .collect()
    }

    pub fn metric_names(&self) -> Vec<String> {
        let guard = self.series.lock().unwrap();
        guard.keys().cloned().collect()
    }
}
