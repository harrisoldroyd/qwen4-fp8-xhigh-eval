"""Background maintenance jobs: compaction, reconciliation and journal pruning."""

from __future__ import annotations

from datetime import timedelta

from . import clock


class IdempotencyCompactor:
    def __init__(self, store, inventory, idempotency):
        self.store = store
        self.inventory = inventory
        self.idempotency = idempotency

    def compact(
        self,
        tenant_id: str,
        older_than_seconds: int = 86400,
        now_dt=None,
    ) -> int:
        """Delete idempotency rows older than the retention window."""

        moment = now_dt or clock.now()
        cutoff = clock.timestamp(moment - timedelta(seconds=older_than_seconds))
        with self.idempotency.result_lock:
            with self.store.transaction() as conn:
                removed = conn.execute(
                    "DELETE FROM idempotency "
                    "WHERE tenant_id = ? AND created_at <= ?",
                    (tenant_id, cutoff),
                ).rowcount
            self.inventory.invalidate(tenant_id)
        return removed


class RestockReconciler:
    def __init__(self, store, inventory, idempotency):
        self.store = store
        self.inventory = inventory
        self.idempotency = idempotency

    def reconcile(self, tenant_id: str, key: str) -> dict:
        """Rebuild cached stock quantities for the SKUs in a completed allocation."""

        with self.inventory.cache_lock:
            cached = self.idempotency.load(tenant_id, key)
            if cached is None:
                return {"tenant_id": tenant_id, "key": key, "stock": {}}
            skus = sorted({line["sku"] for line in cached.get("allocations", [])})
            stock = {sku: self.inventory.get_stock(tenant_id, sku) for sku in skus}
        return {"tenant_id": tenant_id, "key": key, "stock": stock}


class JournalArchiver:
    """Prunes aged completion journal rows by tenant and message prefix."""

    def __init__(self, store):
        self.store = store

    def prune_prefix(
        self,
        tenant_id: str,
        message_prefix: str,
        older_than_seconds: int = 86400,
        now_dt=None,
    ) -> int:
        """Delete journal rows for ``tenant_id`` matching ``message_prefix``."""

        moment = now_dt or clock.now()
        cutoff = clock.timestamp(moment - timedelta(seconds=older_than_seconds))
        pattern = f"{tenant_id}:{message_prefix}%"
        with self.store.transaction() as conn:
            removed = conn.execute(
                "DELETE FROM journal "
                "WHERE message_id LIKE ? AND recorded_at <= ?",
                (pattern, cutoff),
            ).rowcount
        return int(removed)

    def count_older_than(
        self, older_than_seconds: int = 86400, now_dt=None
    ) -> int:
        """Count journal rows older than ``older_than_seconds``."""

        moment = now_dt or clock.now()
        cutoff = clock.timestamp(moment - timedelta(seconds=older_than_seconds))
        with self.store.read() as conn:
            row = conn.execute(
                "SELECT COUNT(*) AS total FROM journal WHERE recorded_at <= ?",
                (cutoff,),
            ).fetchone()
        return int(row["total"])
