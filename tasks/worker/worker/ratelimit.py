"""Per-tenant token-bucket rate limiter."""

from __future__ import annotations

import threading
from datetime import datetime, timedelta

from . import clock


class RateLimiter:
    def __init__(self, rate_per_second: float, burst: int):
        self.rate = float(rate_per_second)
        self.capacity = float(burst or 1)
        self._buckets: dict[str, tuple[float, float]] = {}
        self._lock = threading.Lock()

    def allow(self, tenant_id: str, now_dt=None) -> bool:
        """Consume one token for ``tenant_id`` when quota permits."""

        moment = now_dt or clock.now()
        stamp = moment.timestamp()
        with self._lock:
            tokens, updated = self._buckets.get(tenant_id, (self.capacity, stamp))
            elapsed = max(0.0, stamp - updated)
            tokens = min(self.capacity, tokens + elapsed * self.rate)
            if tokens < 1.0:
                self._buckets[tenant_id] = (tokens, stamp)
                return False
            self._buckets[tenant_id] = (tokens - 1.0, stamp)
            return True

    def next_available_at(self, tenant_id: str, now_dt=None) -> datetime:
        """Estimate the next moment at which ``tenant_id`` will have one token."""

        moment = now_dt or clock.now()
        stamp = moment.timestamp()
        with self._lock:
            tokens, updated = self._buckets.get(tenant_id, (self.capacity, stamp))
            elapsed = max(0.0, stamp - updated)
            current = min(self.capacity, tokens + elapsed * self.rate)
        if current >= 1.0:
            return moment
        if self.rate <= 0.0:
            return moment + timedelta(seconds=60.0)
        needed = (1.0 - current) / self.rate
        return moment + timedelta(seconds=needed)
