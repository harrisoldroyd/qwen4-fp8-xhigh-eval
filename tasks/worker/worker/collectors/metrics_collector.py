"""Rolling ring-buffer latency, throughput and queue-depth metrics collector."""

from __future__ import annotations

import threading
from collections import deque
from dataclasses import dataclass

from .. import clock
from ..config import WorkerConfig


@dataclass(frozen=True)
class SeriesSummary:
    metric: str
    tenant_id: str
    count: int
    min_value: float
    max_value: float
    mean_value: float
    p50: float
    p95: float
    p99: float


class MetricsCollector:
    """In-process rolling window metrics ring buffer with quantile aggregation."""

    def __init__(self, config: WorkerConfig | None = None):
        self.config = config or WorkerConfig()
        self.capacity = max(1, int(self.config.metrics_ring_capacity))
        self.default_window_seconds = max(1, int(self.config.metrics_window_seconds))
        self._lock = threading.RLock()
        self._series: dict[tuple[str, str], deque[tuple[float, float]]] = {}
        self._counters: dict[tuple[str, str], int] = {}
        self._gauges: dict[tuple[str, str], float] = {}

    def record(
        self,
        metric: str,
        value: float,
        *,
        tenant_id: str = "*",
        now_dt=None,
    ) -> None:
        """Record a numeric observation into the rolling ring buffer."""

        moment = now_dt or clock.now()
        stamp = moment.timestamp()
        key = (tenant_id, metric)
        with self._lock:
            buf = self._series.get(key)
            if buf is None:
                buf = deque(maxlen=self.capacity)
                self._series[key] = buf
            buf.append((stamp, float(value)))

    def increment(
        self, counter: str, amount: int = 1, *, tenant_id: str = "*"
    ) -> int:
        """Increment a monotonic counter and return its updated total."""

        key = (tenant_id, counter)
        with self._lock:
            updated = self._counters.get(key, 0) + int(amount)
            self._counters[key] = updated
            return updated

    def set_gauge(
        self, gauge: str, value: float, *, tenant_id: str = "*"
    ) -> float:
        """Set a point-in-time gauge such as active queue depth."""

        key = (tenant_id, gauge)
        with self._lock:
            self._gauges[key] = float(value)
            return self._gauges[key]

    def counter_value(self, counter: str, *, tenant_id: str = "*") -> int:
        """Return the current value of a counter."""

        with self._lock:
            return self._counters.get((tenant_id, counter), 0)

    def gauge_value(self, gauge: str, *, tenant_id: str = "*") -> float:
        """Return the latest gauge reading or 0.0 if unset."""

        with self._lock:
            return self._gauges.get((tenant_id, gauge), 0.0)

    def window_values(
        self,
        metric: str,
        *,
        tenant_id: str = "*",
        window_seconds: int | None = None,
        now_dt=None,
    ) -> list[float]:
        """Return all observed values falling within the active sliding window."""

        moment = now_dt or clock.now()
        window = (
            self.default_window_seconds
            if window_seconds is None
            else max(1, int(window_seconds))
        )
        cutoff = moment.timestamp() - window
        key = (tenant_id, metric)
        with self._lock:
            buf = self._series.get(key)
            if not buf:
                return []
            snapshot = list(buf)
        idx = 0
        while idx < len(snapshot) and snapshot[idx][0] < cutoff:
            idx += 1
        return [val for _ts, val in snapshot[idx:]]

    def percentile(
        self,
        metric: str,
        pct: float,
        *,
        tenant_id: str = "*",
        window_seconds: int | None = None,
        now_dt=None,
    ) -> float:
        """Compute the ``pct``-th percentile over the active sliding window."""

        if pct <= 0.0 or pct > 100.0:
            raise ValueError("percentile must be in (0, 100]")
        values = self.window_values(
            metric,
            tenant_id=tenant_id,
            window_seconds=window_seconds,
            now_dt=now_dt,
        )
        if not values:
            return 0.0
        ordered = sorted(values)
        index = min(len(ordered) - 1, int(len(ordered) * (pct / 100.0)))
        return ordered[index]

    def summary(
        self,
        metric: str,
        *,
        tenant_id: str = "*",
        window_seconds: int | None = None,
        now_dt=None,
    ) -> SeriesSummary:
        """Return count, min, max, mean and p50/p95/p99 for a series."""

        values = self.window_values(
            metric,
            tenant_id=tenant_id,
            window_seconds=window_seconds,
            now_dt=now_dt,
        )
        if not values:
            return SeriesSummary(
                metric=metric,
                tenant_id=tenant_id,
                count=0,
                min_value=0.0,
                max_value=0.0,
                mean_value=0.0,
                p50=0.0,
                p95=0.0,
                p99=0.0,
            )
        ordered = sorted(values)
        total = sum(ordered)
        return SeriesSummary(
            metric=metric,
            tenant_id=tenant_id,
            count=len(ordered),
            min_value=ordered[0],
            max_value=ordered[-1],
            mean_value=round(total / len(ordered), 4),
            p50=self.percentile(
                metric,
                50.0,
                tenant_id=tenant_id,
                window_seconds=window_seconds,
                now_dt=now_dt,
            ),
            p95=self.percentile(
                metric,
                95.0,
                tenant_id=tenant_id,
                window_seconds=window_seconds,
                now_dt=now_dt,
            ),
            p99=self.percentile(
                metric,
                99.0,
                tenant_id=tenant_id,
                window_seconds=window_seconds,
                now_dt=now_dt,
            ),
        )

    def throughput_per_second(
        self,
        metric: str,
        *,
        tenant_id: str = "*",
        window_seconds: int | None = None,
        now_dt=None,
    ) -> float:
        """Estimate observation rate per second across the active window."""

        window = (
            self.default_window_seconds
            if window_seconds is None
            else max(1, int(window_seconds))
        )
        values = self.window_values(
            metric,
            tenant_id=tenant_id,
            window_seconds=window,
            now_dt=now_dt,
        )
        return round(len(values) / float(window), 4)

    def snapshot_all(
        self,
        *,
        tenant_id: str | None = None,
        window_seconds: int | None = None,
        now_dt=None,
    ) -> dict:
        """Export counters, gauges and windowed series summaries."""

        with self._lock:
            series_keys = sorted(
                key
                for key in self._series
                if tenant_id is None or key[0] == tenant_id
            )
            counters = {
                f"{tid}:{name}": val
                for (tid, name), val in sorted(self._counters.items())
                if tenant_id is None or tid == tenant_id
            }
            gauges = {
                f"{tid}:{name}": val
                for (tid, name), val in sorted(self._gauges.items())
                if tenant_id is None or tid == tenant_id
            }
        summaries = {}
        for tid, metric in series_keys:
            summary = self.summary(
                metric,
                tenant_id=tid,
                window_seconds=window_seconds,
                now_dt=now_dt,
            )
            summaries[f"{tid}:{metric}"] = {
                "count": summary.count,
                "min": summary.min_value,
                "max": summary.max_value,
                "mean": summary.mean_value,
                "p50": summary.p50,
                "p95": summary.p95,
                "p99": summary.p99,
            }
        return {
            "counters": counters,
            "gauges": gauges,
            "series": summaries,
        }

    def clear(self) -> None:
        """Reset all in-memory series, counters and gauges."""

        with self._lock:
            self._series.clear()
            self._counters.clear()
            self._gauges.clear()
