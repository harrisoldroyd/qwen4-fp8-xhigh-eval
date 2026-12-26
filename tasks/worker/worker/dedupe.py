"""Duplicate supplier delivery suppression window."""

from __future__ import annotations

from datetime import datetime

from . import clock


class DeliveryDedupe:
    def __init__(self, store, window_seconds: int = 3600):
        self.store = store
        self.window_seconds = int(window_seconds)

    def accept(
        self,
        tenant_id: str,
        event_id: str,
        produced_at: datetime,
        now_dt=None,
    ) -> bool:
        """Return True when ``(tenant_id, event_id)`` should be processed."""

        moment = now_dt or clock.now()
        with self.store.transaction() as conn:
            row = conn.execute(
                "SELECT seen_at FROM deliveries "
                "WHERE tenant_id = ? AND event_id = ?",
                (tenant_id, event_id),
            ).fetchone()
            if row is not None:
                age = (moment - clock.parse(row["seen_at"])).total_seconds()
                if age < 0 or age > self.window_seconds:
                    conn.execute(
                        "DELETE FROM deliveries "
                        "WHERE tenant_id = ? AND event_id = ?",
                        (tenant_id, event_id),
                    )
                else:
                    return False
            conn.execute(
                "INSERT INTO deliveries (tenant_id, event_id, seen_at) "
                "VALUES (?, ?, ?) "
                "ON CONFLICT(tenant_id, event_id) DO UPDATE SET "
                "seen_at = excluded.seen_at",
                (tenant_id, event_id, clock.timestamp(moment)),
            )
        return True
