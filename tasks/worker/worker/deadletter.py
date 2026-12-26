"""Dead-letter persistence and bounded redrive."""

from __future__ import annotations

from datetime import timedelta

from . import clock


class DeadLetterQueue:
    def __init__(self, store, max_redrives: int = 2):
        self.store = store
        self.max_redrives = int(max_redrives)

    def add(
        self,
        *,
        message_id: str,
        tenant_id: str,
        payload: str,
        error: str,
        attempts: int,
        now_dt=None,
    ) -> None:
        """Record a dead-lettered message and mark its queue row dead."""

        now_iso = clock.timestamp(now_dt)
        with self.store.transaction() as conn:
            conn.execute(
                "INSERT INTO dead_letters "
                "(message_id, tenant_id, payload, error, attempts, redrive_count, "
                " created_at, redriven) "
                "VALUES (?, ?, ?, ?, ?, 0, ?, 0) "
                "ON CONFLICT(message_id) DO UPDATE SET "
                "tenant_id = excluded.tenant_id, "
                "payload = excluded.payload, "
                "error = excluded.error, "
                "attempts = excluded.attempts, "
                "created_at = excluded.created_at, "
                "redriven = 0",
                (message_id, tenant_id, payload, error, attempts, now_iso),
            )
            conn.execute(
                "UPDATE messages SET status = 'dead', claimed_by = NULL "
                "WHERE message_id = ?",
                (message_id,),
            )

    def drain(
        self,
        now_dt=None,
        retention_seconds: int = 3600,
        max_redrives: int | None = None,
    ) -> int:
        """Requeue eligible dead letters older than ``retention_seconds``."""

        now_dt = now_dt or clock.now()
        limit = self.max_redrives if max_redrives is None else int(max_redrives)
        cutoff = clock.timestamp(now_dt - timedelta(seconds=retention_seconds))
        redriven = 0
        with self.store.transaction() as conn:
            rows = conn.execute(
                "SELECT id, message_id FROM dead_letters "
                "WHERE redriven = 0 AND redrive_count < ? AND created_at <= ? "
                "ORDER BY id",
                (limit, cutoff),
            ).fetchall()
            for row in rows:
                conn.execute(
                    "UPDATE messages SET status = 'ready', attempts = 0, "
                    "claimed_by = NULL, available_at = ? WHERE message_id = ?",
                    (clock.timestamp(now_dt), row["message_id"]),
                )
                conn.execute(
                    "UPDATE dead_letters "
                    "SET redriven = 1, redrive_count = redrive_count + 1 "
                    "WHERE id = ?",
                    (row["id"],),
                )
                redriven += 1
        return redriven

    def pending(self) -> list[dict]:
        """Return unredriven dead-letter rows ordered by id."""

        with self.store.read() as conn:
            rows = conn.execute(
                "SELECT * FROM dead_letters WHERE redriven = 0 ORDER BY id"
            ).fetchall()
        return [dict(row) for row in rows]
