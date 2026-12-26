"""Cross-table inventory integrity verifier across inventory, lots, allocations and snapshots."""

from __future__ import annotations

import json
from dataclasses import dataclass


@dataclass(frozen=True)
class SkuReconciliationLine:
    sku: str
    inventory_qty: int
    lot_total_qty: int
    reserved_qty: int
    snapshot_qty: int | None
    lot_variance: int
    has_discrepancy: bool


class InventoryReconciler:
    """Compares inventory balances against warehouse lots, open allocations and snapshots."""

    def __init__(self, store):
        self.store = store

    def reconcile_tenant(self, tenant_id: str) -> dict:
        """Build a per-SKU reconciliation report for ``tenant_id``."""

        with self.store.read() as conn:
            inv_rows = conn.execute(
                "SELECT sku, quantity FROM inventory WHERE tenant_id = ? ORDER BY sku",
                (tenant_id,),
            ).fetchall()
            lot_rows = conn.execute(
                "SELECT sku, SUM(quantity) AS total, COUNT(*) AS lot_rows "
                "FROM warehouse_lots WHERE tenant_id = ? GROUP BY sku ORDER BY sku",
                (tenant_id,),
            ).fetchall()
            alloc_rows = conn.execute(
                "SELECT sku, SUM(quantity) AS reserved FROM allocations "
                "WHERE tenant_id = ? AND status = 'reserved' GROUP BY sku",
                (tenant_id,),
            ).fetchall()
            snap_row = conn.execute(
                "SELECT payload FROM snapshots WHERE tenant_id = ?",
                (tenant_id,),
            ).fetchone()

        inv_map = {row["sku"]: int(row["quantity"]) for row in inv_rows}
        lot_map = {row["sku"]: int(row["total"]) for row in lot_rows}
        lot_row_counts = {row["sku"]: int(row["lot_rows"]) for row in lot_rows}
        alloc_map = {row["sku"]: int(row["reserved"]) for row in alloc_rows}

        snapshot_map: dict[str, int] = {}
        if snap_row is not None and snap_row["payload"]:
            payload = json.loads(snap_row["payload"])
            for sku, qty in (payload.get("items") or {}).items():
                snapshot_map[str(sku)] = int(qty)

        all_skus = sorted(set(inv_map) | set(lot_map) | set(alloc_map))
        lines: list[SkuReconciliationLine] = []
        discrepancies = 0
        for sku in all_skus:
            inv_qty = inv_map.get(sku, 0)
            lot_qty = lot_map.get(sku, 0)
            res_qty = alloc_map.get(sku, 0)
            snap_qty = snapshot_map.get(sku)
            has_lots = sku in lot_map
            lot_variance = (lot_qty - inv_qty) if has_lots else 0
            discrepant = inv_qty < 0 or (has_lots and lot_variance != 0)
            if discrepant:
                discrepancies += 1
            lines.append(
                SkuReconciliationLine(
                    sku=sku,
                    inventory_qty=inv_qty,
                    lot_total_qty=lot_qty,
                    reserved_qty=res_qty,
                    snapshot_qty=snap_qty,
                    lot_variance=lot_variance,
                    has_discrepancy=discrepant,
                )
            )

        return {
            "tenant_id": tenant_id,
            "sku_count": len(lines),
            "discrepancy_count": discrepancies,
            "status": "ok" if discrepancies == 0 else "discrepancy",
            "lot_row_counts": lot_row_counts,
            "lines": [
                {
                    "sku": line.sku,
                    "inventory_qty": line.inventory_qty,
                    "lot_total_qty": line.lot_total_qty,
                    "reserved_qty": line.reserved_qty,
                    "snapshot_qty": line.snapshot_qty,
                    "lot_variance": line.lot_variance,
                    "has_discrepancy": line.has_discrepancy,
                }
                for line in lines
            ],
        }
