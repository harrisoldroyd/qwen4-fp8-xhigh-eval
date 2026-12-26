"""Per-tenant idempotency result storage."""

from __future__ import annotations

import json
import threading

from . import clock


class IdempotencyStore:
    def __init__(self, store):
        self.store = store
        self.result_lock = threading.RLock()

    def load(self, tenant_id: str, key: str):
        """Return a previously stored result for ``(tenant_id, key)``, or ``None``."""

        with self.result_lock:
            with self.store.read() as conn:
                row = conn.execute(
                    "SELECT result FROM idempotency "
                    "WHERE tenant_id = ? AND idem_key = ?",
                    (tenant_id, key),
                ).fetchone()
        if row is None:
            return None
        return json.loads(row["result"])

    def save(self, tenant_id: str, key: str, result, now_dt=None) -> None:
        """Persist ``result`` for ``(tenant_id, key)``."""

        with self.result_lock:
            with self.store.transaction() as conn:
                conn.execute(
                    "INSERT INTO idempotency (tenant_id, idem_key, result, created_at) "
                    "VALUES (?, ?, ?, ?) "
                    "ON CONFLICT(tenant_id, idem_key) DO UPDATE SET "
                    "result = excluded.result, created_at = excluded.created_at",
                    (
                        tenant_id,
                        key,
                        json.dumps(result, sort_keys=True),
                        clock.timestamp(now_dt),
                    ),
                )
