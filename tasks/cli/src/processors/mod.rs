//! Log filtering, sliding-window latency metrics, binary batch framing, alert evaluation, and batch routing.

pub mod alert_rules;
pub mod batch_router;
pub mod frame_codec;
pub mod log_filter;
pub mod ring_metrics;

pub use alert_rules::{
    AlertEvaluator, AlertRule, AlertState, AlertTransition, Comparison, Severity,
};
pub use batch_router::{BackoffPolicy, BatchRouter, PriorityLane, RoutedBatch};
pub use frame_codec::{
    crc32_ieee, Frame, FrameDecoder, FrameEncoder, FrameError, FLAG_BATCH, FLAG_COMPRESSED,
    FLAG_HEARTBEAT, FLAG_NONE,
};
pub use log_filter::{
    format_excerpt, parse_log_line, read_tail_window, LevelSummary, LogFilter, LogQuery, LogRecord,
};
pub use ring_metrics::{LatencySummary, MetricsRegistry, RingHistogram};
