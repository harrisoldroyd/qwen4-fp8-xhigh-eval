"""Inventory persistence, reservations, feed application and in-process caching."""

from __future__ import annotations

import threading

from . import clock, feed
from .config import WorkerConfig
from .errors import FeedError, InsufficientStock, InvalidQuantity, UnknownSku


class InventoryService:
    def __init__(self, store, config: WorkerConfig | None = None):
        self.store = store
        self.config = config or WorkerConfig()
        self._cache: dict[tuple[str, str], int] = {}
        self.cache_lock = threading.RLock()

    def get_stock(self, tenant_id: str, sku: str) -> int | None:
        """Return the current quantity for a tenant SKU."""

        key = (tenant_id, sku)
        with self.cache_lock:
            if key in self._cache:
                return self._cache[key]
            row = self._read_row(tenant_id, sku)
            if row is None:
                return None
            self._cache[key] = int(row["quantity"])
            return self._cache[key]

    def snapshot_quantities(self, tenant_id: str) -> dict[str, int]:
        """Return a map of SKU to quantity for ``tenant_id`` from the store."""

        with self.store.read() as conn:
            rows = conn.execute(
                "SELECT sku, quantity FROM inventory "
                "WHERE tenant_id = ? ORDER BY sku",
                (tenant_id,),
            ).fetchall()
        return {row["sku"]: int(row["quantity"]) for row in rows}

    def invalidate(self, tenant_id: str | None = None) -> None:
        """Evict cached quantities for one tenant or the entire cache."""

        with self.cache_lock:
            if tenant_id is None:
                self._cache.clear()
                return
            for key in [key for key in self._cache if key[0] == tenant_id]:
                del self._cache[key]

    def _read_row(self, tenant_id: str, sku: str):
        with self.store.read() as conn:
            row = conn.execute(
                "SELECT tenant_id, sku, quantity, version, updated_at "
                "FROM inventory WHERE tenant_id = ? AND sku = ?",
                (tenant_id, sku),
            ).fetchone()
        return dict(row) if row is not None else None

    def reserve_stock(self, tenant_id: str, sku: str, quantity: int) -> int:
        """Reserve ``quantity`` units of ``sku`` for ``tenant_id``."""

        if quantity <= 0:
            raise InvalidQuantity(quantity)
        with self.store.transaction() as conn:
            row = conn.execute(
                "SELECT quantity FROM inventory "
                "WHERE tenant_id = ? AND sku = ?",
                (tenant_id, sku),
            ).fetchone()
            if row is None:
                raise UnknownSku(sku)
            available = int(row["quantity"])
            if quantity > available:
                raise InsufficientStock(sku, quantity, available)
            conn.execute(
                "UPDATE inventory SET quantity = quantity - ?, updated_at = ? "
                "WHERE tenant_id = ? AND sku = ? AND quantity >= ?",
                (quantity, clock.timestamp(), tenant_id, sku, quantity),
            )
        self.invalidate(tenant_id)
        return quantity

    def release_stock(self, tenant_id: str, sku: str, quantity: int) -> None:
        """Credit previously reserved units back to available stock."""

        with self.store.transaction() as conn:
            conn.execute(
                "UPDATE inventory SET quantity = quantity + ?, updated_at = ? "
                "WHERE tenant_id = ? AND sku = ?",
                (quantity, clock.timestamp(), tenant_id, sku),
            )
        self.invalidate(tenant_id)

    def sync_from_feed(self, tenant_id: str, feed_path, now_dt=None) -> dict:
        """Apply a supplier CSV feed file for ``tenant_id``."""

        now_dt = now_dt or clock.now()
        rows = feed.load_feed(feed_path)
        return self.sync_rows(tenant_id, rows, now_dt=now_dt)

    def sync_rows(
        self, tenant_id: str, rows: list[feed.FeedRow], now_dt=None
    ) -> dict:
        """Apply pre-parsed feed rows atomically for ``tenant_id``."""

        now_dt = now_dt or clock.now()
        try:
            updated = self._store_rows(tenant_id, rows, now_dt)
        except Exception:
            self.invalidate(tenant_id)
            raise
        return {"tenant_id": tenant_id, "updated": updated, "rows": len(rows)}

    def _store_rows(self, tenant_id: str, rows, now_dt) -> int:
        updated = 0
        with self.store.transaction() as conn:
            for row in rows:
                updated += self._apply_entry(conn, tenant_id, row, now_dt)
        return updated

    def _apply_entry(self, conn, tenant_id: str, row: feed.FeedRow, now_dt) -> int:
        if row.quantity < 0:
            raise FeedError(f"negative quantity for {row.sku}")
        cursor = conn.execute(
            "INSERT INTO inventory (tenant_id, sku, quantity, version, updated_at) "
            "VALUES (?, ?, ?, ?, ?) "
            "ON CONFLICT(tenant_id, sku) DO UPDATE SET "
            "quantity = excluded.quantity, "
            "version = excluded.version, "
            "updated_at = excluded.updated_at "
            "WHERE excluded.version > inventory.version",
            (
                tenant_id,
                row.sku,
                row.quantity,
                row.version,
                clock.timestamp(now_dt),
            ),
        )
        if cursor.rowcount:
            with self.cache_lock:
                self._cache[(tenant_id, row.sku)] = row.quantity
            return 1
        return 0

    def set_stock(
        self, tenant_id: str, sku: str, quantity: int, version: int = 1
    ) -> None:
        """Set an absolute stock quantity and revision."""

        with self.store.transaction() as conn:
            conn.execute(
                "INSERT INTO inventory (tenant_id, sku, quantity, version, updated_at) "
                "VALUES (?, ?, ?, ?, ?) "
                "ON CONFLICT(tenant_id, sku) DO UPDATE SET "
                "quantity = excluded.quantity, "
                "version = excluded.version, "
                "updated_at = excluded.updated_at",
                (tenant_id, sku, quantity, version, clock.timestamp()),
            )
        self.invalidate(tenant_id)
