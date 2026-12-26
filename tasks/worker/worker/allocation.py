"""Order allocation and cancellation workflows."""

from __future__ import annotations

from . import clock


class AllocationService:
    def __init__(self, store, inventory, idempotency, webhooks=None):
        self.store = store
        self.inventory = inventory
        self.idempotency = idempotency
        self.webhooks = webhooks

    def allocate(
        self,
        tenant_id: str,
        order_id: str,
        lines,
        idem_key: str,
        now_dt=None,
        webhook_endpoint: str | None = None,
    ):
        """Reserve stock for every line of an order."""

        now_dt = now_dt or clock.now()
        cached = self.idempotency.load(tenant_id, idem_key)
        if cached is not None:
            return cached
        allocations = self._reserve_lines(tenant_id, order_id, lines, now_dt)
        result = {
            "tenant_id": tenant_id,
            "order_id": order_id,
            "status": "allocated",
            "allocations": allocations,
        }
        self.idempotency.save(tenant_id, idem_key, result, now_dt)
        if self.webhooks is not None and webhook_endpoint:
            self.webhooks.enqueue_event(
                tenant_id=tenant_id,
                endpoint=webhook_endpoint,
                event_type="order.allocated",
                payload=result,
                now_dt=now_dt,
            )
        return result

    def _reserve_lines(self, tenant_id: str, order_id: str, lines, now_dt):
        allocations = []
        try:
            for line in lines:
                allocations.append(
                    self._reserve_line(tenant_id, order_id, line, now_dt)
                )
        except Exception:
            for allocation in allocations:
                self.inventory.release_stock(
                    tenant_id, allocation["sku"], allocation["quantity"]
                )
                with self.store.transaction() as conn:
                    conn.execute(
                        "UPDATE allocations SET status = 'released' WHERE id = ?",
                        (allocation["allocation_id"],),
                    )
            raise
        return allocations

    def _reserve_line(self, tenant_id: str, order_id: str, line, now_dt) -> dict:
        sku = line["sku"]
        quantity = int(line["quantity"])
        self.inventory.reserve_stock(tenant_id, sku, quantity)
        with self.store.transaction() as conn:
            cursor = conn.execute(
                "INSERT INTO allocations "
                "(tenant_id, order_id, sku, quantity, status, created_at) "
                "VALUES (?, ?, ?, ?, 'reserved', ?)",
                (
                    tenant_id,
                    order_id,
                    sku,
                    quantity,
                    clock.timestamp(now_dt),
                ),
            )
        return {
            "allocation_id": cursor.lastrowid,
            "sku": sku,
            "quantity": quantity,
        }

    def cancel_order(self, tenant_id: str, order_id: str) -> dict:
        """Release every open reservation recorded for an order."""

        released = 0
        with self.store.transaction() as conn:
            rows = conn.execute(
                "SELECT id, tenant_id, sku, quantity FROM allocations "
                "WHERE tenant_id = ? AND order_id = ? AND status = 'reserved' "
                "ORDER BY id",
                (tenant_id, order_id),
            ).fetchall()
            for row in rows:
                updated = conn.execute(
                    "UPDATE allocations SET status = 'released' "
                    "WHERE id = ? AND status = 'reserved'",
                    (row["id"],),
                )
                if updated.rowcount != 1:
                    continue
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
                released += 1
        self.inventory.invalidate(tenant_id)
        return {"tenant_id": tenant_id, "order_id": order_id, "released": released}
