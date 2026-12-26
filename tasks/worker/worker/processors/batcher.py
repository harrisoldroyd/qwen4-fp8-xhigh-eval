"""Per-tenant micro-batch coalescer with size and age flush triggers."""

from __future__ import annotations

import threading
from dataclasses import dataclass
from datetime import datetime
from typing import Callable

from .. import clock


@dataclass
class _TenantBuffer:
    items: list
    opened_at: datetime


@dataclass(frozen=True)
class BatchStats:
    flushes: int
    items_flushed: int
    pending_items: int


class MicroBatcher:
    """Buffers normalized items per tenant and flushes on size or age thresholds."""

    def __init__(
        self,
        flush_callback: Callable[[str, list, datetime], dict],
        *,
        max_batch_size: int = 50,
        max_age_seconds: float = 5.0,
    ):
        if max_batch_size <= 0:
            raise ValueError("max_batch_size must be positive")
        if max_age_seconds <= 0:
            raise ValueError("max_age_seconds must be positive")
        self.flush_callback = flush_callback
        self.max_batch_size = int(max_batch_size)
        self.max_age_seconds = float(max_age_seconds)
        self._lock = threading.RLock()
        self._buffers: dict[str, _TenantBuffer] = {}
        self._flushes = 0
        self._items_flushed = 0

    def add(self, tenant_id: str, item, now_dt=None) -> dict | None:
        """Append an item to ``tenant_id``'s buffer; flush if threshold is reached."""

        moment = now_dt or clock.now()
        should_flush = False
        with self._lock:
            buf = self._buffers.get(tenant_id)
            if buf is None:
                buf = _TenantBuffer(items=[], opened_at=moment)
                self._buffers[tenant_id] = buf
            buf.items.append(item)
            age = (moment - buf.opened_at).total_seconds()
            if len(buf.items) >= self.max_batch_size or age >= self.max_age_seconds:
                should_flush = True
        if should_flush:
            return self.flush(tenant_id, now_dt=moment)
        return None

    def flush(self, tenant_id: str, now_dt=None) -> dict:
        """Flush all currently buffered items for ``tenant_id`` via the callback."""

        moment = now_dt or clock.now()
        with self._lock:
            buf = self._buffers.get(tenant_id)
            if buf is None or not buf.items:
                return {"tenant_id": tenant_id, "flushed": 0, "updated": 0}
            batch = list(buf.items)
        result = self.flush_callback(tenant_id, batch, moment)
        with self._lock:
            current = self._buffers.get(tenant_id)
            if current is not None:
                del current.items[: len(batch)]
                if not current.items:
                    del self._buffers[tenant_id]
                else:
                    current.opened_at = moment
            self._flushes += 1
            self._items_flushed += len(batch)
        return result

    def flush_expired(self, now_dt=None) -> list[dict]:
        """Flush every tenant buffer whose age exceeds ``max_age_seconds``."""

        moment = now_dt or clock.now()
        expired_tenants: list[str] = []
        with self._lock:
            for tenant_id, buf in self._buffers.items():
                if (moment - buf.opened_at).total_seconds() >= self.max_age_seconds:
                    expired_tenants.append(tenant_id)
        outcomes: list[dict] = []
        for tenant_id in sorted(expired_tenants):
            outcomes.append(self.flush(tenant_id, now_dt=moment))
        return outcomes

    def flush_all(self, now_dt=None) -> list[dict]:
        """Flush all non-empty tenant buffers in deterministic tenant order."""

        moment = now_dt or clock.now()
        with self._lock:
            tenants = sorted(self._buffers)
        return [self.flush(tenant_id, now_dt=moment) for tenant_id in tenants]

    def discard(self, tenant_id: str) -> int:
        """Drop buffered items for ``tenant_id`` without invoking the callback."""

        with self._lock:
            buf = self._buffers.pop(tenant_id, None)
            return len(buf.items) if buf is not None else 0

    def pending_count(self, tenant_id: str | None = None) -> int:
        """Return buffered item count for one tenant or across all tenants."""

        with self._lock:
            if tenant_id is not None:
                buf = self._buffers.get(tenant_id)
                return len(buf.items) if buf is not None else 0
            return sum(len(buf.items) for buf in self._buffers.values())

    def stats(self) -> BatchStats:
        """Return cumulative flush counts and current pending buffer depth."""

        with self._lock:
            return BatchStats(
                flushes=self._flushes,
                items_flushed=self._items_flushed,
                pending_items=sum(len(buf.items) for buf in self._buffers.values()),
            )
