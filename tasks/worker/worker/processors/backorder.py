"""Partial-fill allocation and split-shipment backorder planning."""

from __future__ import annotations

from dataclasses import dataclass

from .. import clock
from ..allocation import AllocationService
from ..errors import InvalidQuantity, UnknownSku
from ..inventory import InventoryService


@dataclass(frozen=True)
class SplitPlan:
    tenant_id: str
    order_id: str
    sku: str
    requested_qty: int
    allocated_qty: int
    backordered_qty: int
    split_id: int | None
    backorder_id: int | None
    status: str


class BackorderPlanner:
    """Splits orders across immediate stock and pending backorder restock waves."""

    def __init__(
        self,
        store,
        inventory: InventoryService,
        allocator: AllocationService,
    ):
        self.store = store
        self.inventory = inventory
        self.allocator = allocator

    def plan_order(
        self,
        tenant_id: str,
        order_id: str,
        sku: str,
        quantity: int,
        idem_key: str,
        now_dt=None,
    ) -> SplitPlan:
        """Allocate available stock immediately and queue any shortage as a backorder."""

        if quantity <= 0:
            raise InvalidQuantity(quantity)
        available = self.inventory.snapshot_quantities(tenant_id).get(sku)
        if available is None:
            raise UnknownSku(sku)

        moment = now_dt or clock.now()
        now_iso = clock.timestamp(moment)
        immediate = min(int(available), int(quantity))
        remainder = int(quantity) - immediate
        split_id: int | None = None
        backorder_id: int | None = None

        if immediate > 0:
            alloc_result = self.allocator.allocate(
                tenant_id,
                f"{order_id}#split-1",
                [{"sku": sku, "quantity": immediate}],
                f"{idem_key}:split-1",
                now_dt=moment,
            )
            allocation_id = int(alloc_result["allocations"][0]["allocation_id"])
            with self.store.transaction() as conn:
                cursor = conn.execute(
                    "INSERT INTO shipment_splits "
                    "(tenant_id, order_id, split_index, sku, quantity, "
                    " allocation_id, status, created_at, updated_at) "
                    "VALUES (?, ?, 1, ?, ?, ?, 'allocated', ?, ?)",
                    (
                        tenant_id,
                        order_id,
                        sku,
                        immediate,
                        allocation_id,
                        now_iso,
                        now_iso,
                    ),
                )
                split_id = int(cursor.lastrowid)

        if remainder > 0:
            with self.store.transaction() as conn:
                cursor = conn.execute(
                    "INSERT INTO backorders "
                    "(tenant_id, order_id, sku, requested_qty, remaining_qty, "
                    " status, created_at, updated_at) "
                    "VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)",
                    (
                        tenant_id,
                        order_id,
                        sku,
                        int(quantity),
                        remainder,
                        now_iso,
                        now_iso,
                    ),
                )
                backorder_id = int(cursor.lastrowid)

        if remainder == 0:
            status = "allocated"
        elif immediate > 0:
            status = "partial"
        else:
            status = "backordered"

        return SplitPlan(
            tenant_id=tenant_id,
            order_id=order_id,
            sku=sku,
            requested_qty=int(quantity),
            allocated_qty=immediate,
            backordered_qty=remainder,
            split_id=split_id,
            backorder_id=backorder_id,
            status=status,
        )

    def fulfill_pending(
        self, tenant_id: str, sku: str | None = None, now_dt=None
    ) -> dict:
        """Release additional shipment splits for pending backorders after restock."""

        moment = now_dt or clock.now()
        now_iso = clock.timestamp(moment)
        with self.store.read() as conn:
            if sku is not None:
                rows = conn.execute(
                    "SELECT id, order_id, sku, remaining_qty FROM backorders "
                    "WHERE tenant_id = ? AND sku = ? AND status = 'pending' "
                    "ORDER BY id",
                    (tenant_id, sku),
                ).fetchall()
            else:
                rows = conn.execute(
                    "SELECT id, order_id, sku, remaining_qty FROM backorders "
                    "WHERE tenant_id = ? AND status = 'pending' ORDER BY id",
                    (tenant_id,),
                ).fetchall()

        fulfilled_orders = 0
        units_allocated = 0
        created_splits: list[int] = []

        for row in rows:
            bo_id = int(row["id"])
            order_id = row["order_id"]
            bo_sku = row["sku"]
            remaining = int(row["remaining_qty"])
            available = self.inventory.snapshot_quantities(tenant_id).get(bo_sku) or 0
            if available <= 0 or remaining <= 0:
                continue
            fill_qty = min(int(available), remaining)
            with self.store.read() as conn:
                max_idx_row = conn.execute(
                    "SELECT COALESCE(MAX(split_index), 0) AS idx "
                    "FROM shipment_splits WHERE tenant_id = ? AND order_id = ?",
                    (tenant_id, order_id),
                ).fetchone()
            next_idx = int(max_idx_row["idx"]) + 1
            alloc_result = self.allocator.allocate(
                tenant_id,
                f"{order_id}#split-{next_idx}",
                [{"sku": bo_sku, "quantity": fill_qty}],
                f"backorder:{bo_id}:split-{next_idx}",
                now_dt=moment,
            )
            allocation_id = int(alloc_result["allocations"][0]["allocation_id"])
            new_remaining = remaining - fill_qty
            new_status = "fulfilled" if new_remaining == 0 else "pending"
            with self.store.transaction() as conn:
                cursor = conn.execute(
                    "INSERT INTO shipment_splits "
                    "(tenant_id, order_id, split_index, sku, quantity, "
                    " allocation_id, status, created_at, updated_at) "
                    "VALUES (?, ?, ?, ?, ?, ?, 'allocated', ?, ?)",
                    (
                        tenant_id,
                        order_id,
                        next_idx,
                        bo_sku,
                        fill_qty,
                        allocation_id,
                        now_iso,
                        now_iso,
                    ),
                )
                created_splits.append(int(cursor.lastrowid))
                conn.execute(
                    "UPDATE backorders SET remaining_qty = ?, status = ?, updated_at = ? "
                    "WHERE id = ?",
                    (new_remaining, new_status, now_iso, bo_id),
                )
            units_allocated += fill_qty
            if new_status == "fulfilled":
                fulfilled_orders += 1

        return {
            "tenant_id": tenant_id,
            "fulfilled_backorders": fulfilled_orders,
            "units_allocated": units_allocated,
            "split_ids": created_splits,
        }

    def mark_shipped(
        self, tenant_id: str, split_id: int, now_dt=None
    ) -> dict:
        """Confirm a shipment split has physically left the warehouse."""

        moment = now_dt or clock.now()
        now_iso = clock.timestamp(moment)
        with self.store.transaction() as conn:
            split = conn.execute(
                "SELECT id, order_id, sku, quantity, allocation_id, status "
                "FROM shipment_splits WHERE tenant_id = ? AND id = ?",
                (tenant_id, int(split_id)),
            ).fetchone()
            if split is None:
                raise ValueError(f"unknown split_id {split_id}")
            if split["status"] != "allocated":
                raise ValueError(
                    f"split {split_id} cannot ship from status {split['status']!r}"
                )
            updated = conn.execute(
                "UPDATE allocations SET status = 'fulfilled' "
                "WHERE id = ? AND status = 'reserved'",
                (int(split["allocation_id"]),),
            )
            if updated.rowcount != 1:
                raise ValueError(
                    f"allocation {split['allocation_id']} is no longer reserved"
                )
            conn.execute(
                "UPDATE shipment_splits SET status = 'shipped', updated_at = ? "
                "WHERE id = ?",
                (now_iso, int(split_id)),
            )
        return {
            "tenant_id": tenant_id,
            "split_id": int(split_id),
            "order_id": split["order_id"],
            "status": "shipped",
        }

    def cancel_split_order(
        self, tenant_id: str, order_id: str, now_dt=None
    ) -> dict:
        """Cancel pending backorders and release open split allocations for an order."""

        moment = now_dt or clock.now()
        now_iso = clock.timestamp(moment)
        with self.store.transaction() as conn:
            cancelled_bo = conn.execute(
                "UPDATE backorders SET status = 'cancelled', remaining_qty = 0, "
                "updated_at = ? "
                "WHERE tenant_id = ? AND order_id = ? AND status = 'pending'",
                (now_iso, tenant_id, order_id),
            ).rowcount

        with self.store.read() as conn:
            splits = conn.execute(
                "SELECT id, sku, quantity, allocation_id, status "
                "FROM shipment_splits "
                "WHERE tenant_id = ? AND order_id = ? AND status != 'cancelled' "
                "ORDER BY split_index",
                (tenant_id, order_id),
            ).fetchall()

        released_splits = 0
        released_units = 0
        for split in splits:
            qty = int(split["quantity"])
            self.inventory.release_stock(tenant_id, split["sku"], qty)
            with self.store.transaction() as conn:
                conn.execute(
                    "UPDATE allocations SET status = 'released' WHERE id = ?",
                    (int(split["allocation_id"]),),
                )
                conn.execute(
                    "UPDATE shipment_splits SET status = 'cancelled', updated_at = ? "
                    "WHERE id = ?",
                    (now_iso, int(split["id"])),
                )
            released_splits += 1
            released_units += qty

        self.inventory.invalidate(tenant_id)
        return {
            "tenant_id": tenant_id,
            "order_id": order_id,
            "cancelled_backorders": cancelled_bo,
            "released_splits": released_splits,
            "released_units": released_units,
        }

    def list_splits(
        self, tenant_id: str, order_id: str | None = None
    ) -> list[dict]:
        """Return recorded shipment splits for a tenant or specific order."""

        with self.store.read() as conn:
            if order_id is not None:
                rows = conn.execute(
                    "SELECT * FROM shipment_splits "
                    "WHERE tenant_id = ? AND order_id = ? ORDER BY split_index",
                    (tenant_id, order_id),
                ).fetchall()
            else:
                rows = conn.execute(
                    "SELECT * FROM shipment_splits "
                    "WHERE tenant_id = ? ORDER BY id",
                    (tenant_id,),
                ).fetchall()
        return [dict(row) for row in rows]

    def list_backorders(
        self, tenant_id: str, status: str | None = None
    ) -> list[dict]:
        """Return backorder rows for a tenant, optionally filtered by status."""

        with self.store.read() as conn:
            if status is not None:
                rows = conn.execute(
                    "SELECT * FROM backorders "
                    "WHERE tenant_id = ? AND status = ? ORDER BY id",
                    (tenant_id, status),
                ).fetchall()
            else:
                rows = conn.execute(
                    "SELECT * FROM backorders WHERE tenant_id = ? ORDER BY id",
                    (tenant_id,),
                ).fetchall()
        return [dict(row) for row in rows]
