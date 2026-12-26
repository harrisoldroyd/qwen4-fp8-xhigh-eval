"""Prometheus 0.0.4 exposition text formatter for worker telemetry."""

from __future__ import annotations

import re

from .. import journal, queue
from ..collectors.metrics_collector import MetricsCollector
from ..collectors.staleness import StalenessTracker
from ..config import WorkerConfig
from ..deadletter import DeadLetterQueue
from ..webhooks import WebhookDispatcher

PROM_NAME_RE = re.compile(r"[^a-zA-Z0-9_:]")


def sanitize_metric_name(name: str) -> str:
    """Convert an internal dotted metric identifier into a valid Prometheus metric name."""

    cleaned = PROM_NAME_RE.sub("_", name.strip())
    if not cleaned or cleaned[0].isdigit():
        cleaned = f"worker_{cleaned}"
    return cleaned


def escape_label_value(value: str) -> str:
    """Escape backslashes, double quotes and newlines inside Prometheus label values."""

    return (
        str(value)
        .replace("\\", "\\\\")
        .replace('"', '\\"')
        .replace("\n", "\\n")
    )


def format_sample(
    metric_name: str, value: int | float, labels: dict[str, str] | None = None
) -> str:
    """Format a single Prometheus exposition sample line."""

    if labels:
        rendered = ",".join(
            f'{key}="{escape_label_value(val)}"'
            for key, val in sorted(labels.items())
        )
        return f"{metric_name}{{{rendered}}} {value}"
    return f"{metric_name} {value}"


class PrometheusFormatter:
    """Renders queue, inventory, staleness, webhook and ring-buffer metrics in Prometheus text."""

    def __init__(
        self,
        store,
        *,
        config: WorkerConfig | None = None,
        metrics: MetricsCollector | None = None,
    ):
        self.store = store
        self.config = config or WorkerConfig()
        self.metrics = metrics or MetricsCollector(self.config)
        self.staleness = StalenessTracker(store, self.config)
        self.webhooks = WebhookDispatcher(store, self.config)
        self.dlq = DeadLetterQueue(store, max_redrives=self.config.max_dlq_redrives)

    def render(self, now_dt=None) -> str:
        """Return a complete Prometheus exposition payload."""

        lines: list[str] = []

        lines.append("# HELP worker_queue_messages Queue rows grouped by status.")
        lines.append("# TYPE worker_queue_messages gauge")
        for status, total in sorted(queue.status_counts(self.store).items()):
            lines.append(
                format_sample("worker_queue_messages", total, {"status": status})
            )

        lines.append("# HELP worker_journal_entries_total Total completed journal entries.")
        lines.append("# TYPE worker_journal_entries_total counter")
        lines.append(
            format_sample("worker_journal_entries_total", journal.count(self.store))
        )

        lines.append("# HELP worker_dlq_pending Pending unredriven dead-letter messages.")
        lines.append("# TYPE worker_dlq_pending gauge")
        lines.append(format_sample("worker_dlq_pending", len(self.dlq.pending())))

        lines.append("# HELP worker_webhooks_outbox Outbox webhooks grouped by status.")
        lines.append("# TYPE worker_webhooks_outbox gauge")
        for status, total in sorted(self.webhooks.status_counts().items()):
            lines.append(
                format_sample("worker_webhooks_outbox", total, {"status": status})
            )

        lines.append("# HELP worker_feed_age_seconds Age in seconds since last feed update.")
        lines.append("# TYPE worker_feed_age_seconds gauge")
        for item in self.staleness.list_status(now_dt=now_dt):
            lines.append(
                format_sample(
                    "worker_feed_age_seconds",
                    item.age_seconds,
                    {
                        "tenant": item.tenant_id,
                        "source": item.source_id,
                        "status": item.status,
                    },
                )
            )

        snap = self.metrics.snapshot_all(now_dt=now_dt)
        if snap["counters"]:
            lines.append("# HELP worker_collector_counter_total Internal collector counters.")
            lines.append("# TYPE worker_collector_counter_total counter")
            for composite, total in sorted(snap["counters"].items()):
                tenant_id, _, name = composite.partition(":")
                lines.append(
                    format_sample(
                        "worker_collector_counter_total",
                        total,
                        {"tenant": tenant_id, "name": sanitize_metric_name(name)},
                    )
                )

        if snap["series"]:
            lines.append(
                "# HELP worker_latency_quantile_ms Rolling latency quantiles in milliseconds."
            )
            lines.append("# TYPE worker_latency_quantile_ms gauge")
            for composite, stats in sorted(snap["series"].items()):
                tenant_id, _, name = composite.partition(":")
                metric_label = sanitize_metric_name(name)
                for q_label, q_key in (("0.5", "p50"), ("0.95", "p95"), ("0.99", "p99")):
                    lines.append(
                        format_sample(
                            "worker_latency_quantile_ms",
                            stats[q_key],
                            {
                                "tenant": tenant_id,
                                "series": metric_label,
                                "quantile": q_label,
                            },
                        )
                    )

        return "\n".join(lines) + "\n"
