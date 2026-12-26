"""Completed-message audit journal."""

from __future__ import annotations

import json

from . import clock


def record(conn, message, result, now_dt=None) -> None:
    """Persist one completion journal row for ``message``."""

    conn.execute(
        "INSERT INTO journal (message_id, worker_id, result, recorded_at) "
        "VALUES (?, ?, ?, ?) "
        "ON CONFLICT(message_id) DO UPDATE SET "
        "result = excluded.result, recorded_at = excluded.recorded_at",
        (
            message["message_id"],
            message.get("claimed_by") or "unknown",
            json.dumps(result, sort_keys=True, default=str),
            clock.timestamp(now_dt),
        ),
    )


def count(store) -> int:
    """Return total rows stored in the completion journal."""

    with store.read() as conn:
        row = conn.execute("SELECT COUNT(*) AS total FROM journal").fetchone()
    return int(row["total"])
