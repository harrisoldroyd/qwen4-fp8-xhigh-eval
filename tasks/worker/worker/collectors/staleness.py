"""Feed freshness tracking and SLA staleness classification."""

from __future__ import annotations

from dataclasses import dataclass

from .. import clock
from ..config import WorkerConfig


@dataclass(frozen=True)
class FeedStaleness:
    tenant_id: str
    source_id: str
    last_poll_at: str
    last_item_at: str | None
    age_seconds: float
    consecutive_errors: int
    last_error: str | None
    status: str


class StalenessTracker:
    """Tracks collector poll freshness and computes SLA staleness states."""

    def __init__(self, store, config: WorkerConfig | None = None):
        self.store = store
        self.config = config or WorkerConfig()

    def record_poll_success(
        self,
        tenant_id: str,
        source_id: str,
        *,
        items_received: int = 0,
        now_dt=None,
    ) -> FeedStaleness:
        """Record a successful collector poll and update freshness timestamps."""

        moment = now_dt or clock.now()
        now_iso = clock.timestamp(moment)
        with self.store.transaction() as conn:
            existing = conn.execute(
                "SELECT last_item_at FROM feed_staleness "
                "WHERE tenant_id = ? AND source_id = ?",
                (tenant_id, source_id),
            ).fetchone()
            prior_item_at = existing["last_item_at"] if existing is not None else None
            item_at = now_iso if items_received > 0 else prior_item_at
            conn.execute(
                "INSERT INTO feed_staleness "
                "(tenant_id, source_id, last_poll_at, last_item_at, "
                " consecutive_errors, last_error, status) "
                "VALUES (?, ?, ?, ?, 0, NULL, 'fresh') "
                "ON CONFLICT(tenant_id, source_id) DO UPDATE SET "
                "last_poll_at = excluded.last_poll_at, "
                "last_item_at = excluded.last_item_at, "
                "consecutive_errors = 0, "
                "last_error = NULL, "
                "status = 'fresh'",
                (tenant_id, source_id, now_iso, item_at),
            )
        return FeedStaleness(
            tenant_id=tenant_id,
            source_id=source_id,
            last_poll_at=now_iso,
            last_item_at=item_at,
            age_seconds=0.0,
            consecutive_errors=0,
            last_error=None,
            status="fresh",
        )

    def record_poll_error(
        self,
        tenant_id: str,
        source_id: str,
        error: str,
        now_dt=None,
    ) -> FeedStaleness:
        """Increment consecutive error count for a source after a poll failure."""

        moment = now_dt or clock.now()
        now_iso = clock.timestamp(moment)
        with self.store.transaction() as conn:
            existing = conn.execute(
                "SELECT last_poll_at, last_item_at, consecutive_errors "
                "FROM feed_staleness WHERE tenant_id = ? AND source_id = ?",
                (tenant_id, source_id),
            ).fetchone()
            if existing is None:
                err_count = 1
                last_poll = now_iso
                last_item = None
            else:
                err_count = int(existing["consecutive_errors"]) + 1
                last_poll = existing["last_poll_at"]
                last_item = existing["last_item_at"]
            status = "stale" if err_count >= 3 else "degraded"
            conn.execute(
                "INSERT INTO feed_staleness "
                "(tenant_id, source_id, last_poll_at, last_item_at, "
                " consecutive_errors, last_error, status) "
                "VALUES (?, ?, ?, ?, ?, ?, ?) "
                "ON CONFLICT(tenant_id, source_id) DO UPDATE SET "
                "consecutive_errors = excluded.consecutive_errors, "
                "last_error = excluded.last_error, "
                "status = excluded.status",
                (tenant_id, source_id, last_poll, last_item, err_count, error, status),
            )
        age = max(0.0, (moment - clock.parse(last_poll)).total_seconds())
        return FeedStaleness(
            tenant_id=tenant_id,
            source_id=source_id,
            last_poll_at=last_poll,
            last_item_at=last_item,
            age_seconds=age,
            consecutive_errors=err_count,
            last_error=error,
            status=status,
        )

    def evaluate(
        self,
        tenant_id: str,
        source_id: str,
        *,
        warning_seconds: int | None = None,
        critical_seconds: int | None = None,
        now_dt=None,
    ) -> FeedStaleness:
        """Compute current staleness status for a single feed source."""

        moment = now_dt or clock.now()
        warn = (
            self.config.staleness_warning_seconds
            if warning_seconds is None
            else warning_seconds
        )
        crit = (
            self.config.staleness_critical_seconds
            if critical_seconds is None
            else critical_seconds
        )
        with self.store.read() as conn:
            row = conn.execute(
                "SELECT tenant_id, source_id, last_poll_at, last_item_at, "
                "consecutive_errors, last_error "
                "FROM feed_staleness WHERE tenant_id = ? AND source_id = ?",
                (tenant_id, source_id),
            ).fetchone()
        if row is None:
            return FeedStaleness(
                tenant_id=tenant_id,
                source_id=source_id,
                last_poll_at="",
                last_item_at=None,
                age_seconds=float("inf"),
                consecutive_errors=0,
                last_error=None,
                status="missing",
            )
        return self._classify_row(row, moment, warn, crit)

    def list_status(
        self,
        tenant_id: str | None = None,
        *,
        warning_seconds: int | None = None,
        critical_seconds: int | None = None,
        now_dt=None,
    ) -> list[FeedStaleness]:
        """Return evaluated staleness records for one tenant or all tenants."""

        moment = now_dt or clock.now()
        warn = (
            self.config.staleness_warning_seconds
            if warning_seconds is None
            else warning_seconds
        )
        crit = (
            self.config.staleness_critical_seconds
            if critical_seconds is None
            else critical_seconds
        )
        with self.store.read() as conn:
            if tenant_id is not None:
                rows = conn.execute(
                    "SELECT tenant_id, source_id, last_poll_at, last_item_at, "
                    "consecutive_errors, last_error "
                    "FROM feed_staleness WHERE tenant_id = ? ORDER BY source_id",
                    (tenant_id,),
                ).fetchall()
            else:
                rows = conn.execute(
                    "SELECT tenant_id, source_id, last_poll_at, last_item_at, "
                    "consecutive_errors, last_error "
                    "FROM feed_staleness ORDER BY tenant_id, source_id"
                ).fetchall()
        return [self._classify_row(row, moment, warn, crit) for row in rows]

    def summary_counts(self, tenant_id: str | None = None, now_dt=None) -> dict[str, int]:
        """Return counts of sources grouped by staleness classification."""

        counts = {"fresh": 0, "degraded": 0, "stale": 0}
        for entry in self.list_status(tenant_id=tenant_id, now_dt=now_dt):
            counts[entry.status] = counts.get(entry.status, 0) + 1
        return counts

    def _classify_row(
        self, row, moment, warning_seconds: int, critical_seconds: int
    ) -> FeedStaleness:
        reference = row["last_item_at"] or row["last_poll_at"]
        age = max(0.0, (moment - clock.parse(reference)).total_seconds())
        errors = int(row["consecutive_errors"])
        if age >= critical_seconds or errors >= 3:
            status = "stale"
        elif age >= warning_seconds or errors > 0:
            status = "degraded"
        else:
            status = "fresh"
        return FeedStaleness(
            tenant_id=row["tenant_id"],
            source_id=row["source_id"],
            last_poll_at=row["last_poll_at"],
            last_item_at=row["last_item_at"],
            age_seconds=round(age, 3),
            consecutive_errors=errors,
            last_error=row["last_error"],
            status=status,
        )
