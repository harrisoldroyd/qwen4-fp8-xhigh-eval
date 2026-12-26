"""Reservation expiry sweeps."""

from __future__ import annotations

from datetime import timedelta

from . import clock
from .config import WorkerConfig
from .lease import LeaseRegistry

GLOBAL_LEASE_KEY = "*"


class ExpirySweeper:
    def __init__(self, store, inventory, config: WorkerConfig | None = None):
        self.store = store
        self.inventory = inventory
        self.config = config or WorkerConfig()

    def sweep(
        self, tenant_id: str, now_dt=None, batch_size: int | None = None
    ) -> dict:
        """Expire stale reservations for ``tenant_id`` in batches."""

        now_dt = now_dt or clock.now()
        batch_size = batch_size or self.config.sweep_batch_size
        cutoff = clock.timestamp(
            now_dt - timedelta(seconds=self.config.expiry_ttl_seconds)
        )
        expired = 0
        while True:
            with self.store.read() as conn:
                rows = conn.execute(
                    "SELECT id, tenant_id, sku, quantity FROM allocations "
                    "WHERE tenant_id = ? AND status = 'reserved' AND created_at <= ? "
                    "ORDER BY id LIMIT ?",
                    (tenant_id, cutoff, batch_size),
                ).fetchall()
            if not rows:
                break
            with self.store.transaction() as conn:
                for row in rows:
                    if self._release(conn, row):
                        expired += 1
            if len(rows) < batch_size:
                break
        self.inventory.invalidate(tenant_id)
        return {"tenant_id": tenant_id, "expired": expired}

    def _release(self, conn, row) -> bool:
        """Expire one reservation; return True when it was still reserved."""

        updated = conn.execute(
            "UPDATE allocations SET status = 'expired' "
            "WHERE id = ? AND status = 'reserved'",
            (row["id"],),
        )
        if updated.rowcount != 1:
            return False
        conn.execute(
            "UPDATE inventory SET quantity = quantity + ?, updated_at = ? "
            "WHERE tenant_id = ? AND sku = ?",
            (
                row["quantity"],
                clock.timestamp(),
                row["tenant_id"],
                row["sku"],
            ),
        )
        return True

    def sweep_all(
        self,
        now_dt=None,
        registry: LeaseRegistry | None = None,
    ) -> dict:
        """Expire stale reservations across all tenants under the global lease."""

        moment = now_dt or clock.now()
        registry = registry or LeaseRegistry(self.store)
        if not registry.acquire(
            GLOBAL_LEASE_KEY, "sweeper", self.config.lease_seconds, moment
        ):
            return {"expired": 0, "tenants": 0, "skipped": True}
        try:
            cutoff = clock.timestamp(
                moment - timedelta(seconds=self.config.expiry_ttl_seconds)
            )
            with self.store.read() as conn:
                rows = conn.execute(
                    "SELECT id, tenant_id, sku, quantity FROM allocations "
                    "WHERE status = 'reserved' AND created_at <= ? ORDER BY id",
                    (cutoff,),
                ).fetchall()
            restored: dict[tuple[str, str], int] = {}
            expired = 0
            tenants: set[str] = set()
            with self.store.transaction() as conn:
                for row in rows:
                    updated = conn.execute(
                        "UPDATE allocations SET status = 'expired' "
                        "WHERE id = ? AND status = 'reserved'",
                        (row["id"],),
                    )
                    if updated.rowcount != 1:
                        continue
                    key = (row["tenant_id"], row["sku"])
                    restored[key] = restored.get(key, 0) + int(row["quantity"])
                    tenants.add(row["tenant_id"])
                    expired += 1
                for (tenant_id, sku), quantity in restored.items():
                    conn.execute(
                        "UPDATE inventory SET quantity = quantity + ?, updated_at = ? "
                        "WHERE tenant_id = ? AND sku = ?",
                        (quantity, clock.timestamp(moment), tenant_id, sku),
                    )
            self.inventory.invalidate()
            return {
                "expired": expired,
                "tenants": len(tenants),
            }
        finally:
            registry.release(GLOBAL_LEASE_KEY, "sweeper", now_dt=moment)
