"""Durable sharded message queue backed by SQLite."""

from __future__ import annotations

from datetime import timedelta

from . import clock

READY = "ready"
IN_FLIGHT = "in_flight"
ACKED = "acked"
DEAD = "dead"


def enqueue(
    conn,
    *,
    message_id: str,
    tenant_id: str,
    kind: str,
    payload: str,
    now_dt=None,
    available_at: str | None = None,
    shard: int = 0,
    sequence: int = 0,
) -> None:
    """Insert a ready queue message."""

    created_at = clock.timestamp(now_dt)
    conn.execute(
        "INSERT INTO messages "
        "(message_id, tenant_id, kind, payload, status, attempts, available_at, "
        " shard, sequence, created_at) "
        "VALUES (?, ?, ?, ?, 'ready', 0, ?, ?, ?, ?)",
        (
            message_id,
            tenant_id,
            kind,
            payload,
            available_at or created_at,
            shard,
            sequence,
            created_at,
        ),
    )


def claim(store, worker_id: str, now_dt=None, lease_seconds: int = 60):
    """Claim the next eligible ready message for ``worker_id``."""

    now_dt = now_dt or clock.now()
    now_iso = clock.timestamp(now_dt)
    lease_until = clock.timestamp(now_dt + timedelta(seconds=lease_seconds))
    with store.transaction() as conn:
        row = conn.execute(
            "SELECT * FROM messages "
            "WHERE status = 'ready' AND available_at <= ? "
            "ORDER BY shard, sequence, id LIMIT 1",
            (now_iso,),
        ).fetchone()
        if row is None:
            return None
        updated = conn.execute(
            "UPDATE messages SET status = 'in_flight', claimed_by = ?, "
            "available_at = ?, attempts = attempts + 1 "
            "WHERE id = ? AND status = 'ready'",
            (worker_id, lease_until, row["id"]),
        )
        if updated.rowcount != 1:
            return None
        fresh = conn.execute(
            "SELECT * FROM messages WHERE id = ?", (row["id"],)
        ).fetchone()
        return dict(fresh)


def reclaim_expired(store, now_dt=None) -> int:
    """Return in-flight messages with lapsed leases back to ready."""

    now_iso = clock.timestamp(now_dt)
    with store.transaction() as conn:
        updated = conn.execute(
            "UPDATE messages SET status = 'ready', claimed_by = NULL "
            "WHERE status = 'in_flight' AND available_at <= ?",
            (now_iso,),
        )
        return int(updated.rowcount)


def ack(conn, message_id: str) -> None:
    """Mark a claimed message as completed."""

    conn.execute(
        "UPDATE messages SET status = 'acked', claimed_by = NULL WHERE message_id = ?",
        (message_id,),
    )


def requeue(conn, message_id: str, available_at: str) -> None:
    """Return a failed message to the ready state."""

    conn.execute(
        "UPDATE messages SET status = 'ready', claimed_by = NULL, available_at = ? "
        "WHERE message_id = ?",
        (available_at, message_id),
    )


def get(store, message_id: str):
    """Fetch one message row as a dict, or ``None``."""

    with store.read() as conn:
        row = conn.execute(
            "SELECT * FROM messages WHERE message_id = ?", (message_id,)
        ).fetchone()
    return dict(row) if row is not None else None


def status_counts(store) -> dict[str, int]:
    """Return counts of queue rows grouped by status."""

    with store.read() as conn:
        rows = conn.execute(
            "SELECT status, COUNT(*) AS total FROM messages GROUP BY status"
        ).fetchall()
    return {row["status"]: int(row["total"]) for row in rows}
