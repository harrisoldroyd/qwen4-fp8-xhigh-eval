"""Daily and shift operational digest builder across queue, inventory, backorders and alerts."""

from __future__ import annotations

from dataclasses import dataclass

from .. import clock, journal, queue
from ..collectors.staleness import StalenessTracker
from ..config import WorkerConfig
from ..deadletter import DeadLetterQueue
from ..processors.alerting import AlertEvaluator
from ..webhooks import WebhookDispatcher
from .templates import (
    build_section,
    compute_backorder_aging,
    compute_fill_rate,
    compute_inventory_turn_ratio,
    summarize_allocation_statuses,
)


@dataclass(frozen=True)
class OperationalDigest:
    tenant_id: str | None
    generated_at: str
    inventory_skus: int
    total_on_hand: int
    fill_rate_pct: float
    inventory_turn_ratio: float
    open_backorders: int
    open_alerts: int
    queue_counts: dict[str, int]
    webhook_counts: dict[str, int]
    staleness_counts: dict[str, int]
    allocation_units_by_status: dict[str, int]
    backorder_aging: dict[str, int]
    sections: list[dict]


class DigestBuilder:
    """Builds consolidated operational digests for a tenant or the entire cluster."""

    def __init__(self, store, config: WorkerConfig | None = None):
        self.store = store
        self.config = config or WorkerConfig()
        self.staleness = StalenessTracker(store, self.config)
        self.alerts = AlertEvaluator(store, self.config)
        self.webhooks = WebhookDispatcher(store, self.config)
        self.dlq = DeadLetterQueue(store, max_redrives=self.config.max_dlq_redrives)

    def build(
        self, tenant_id: str | None = None, now_dt=None
    ) -> OperationalDigest:
        """Aggregate operational metrics into a structured digest."""

        moment = now_dt or clock.now()
        generated_at = clock.timestamp(moment)
        with self.store.read() as conn:
            if tenant_id is not None:
                inv_rows = conn.execute(
                    "SELECT sku, quantity FROM inventory WHERE tenant_id = ?",
                    (tenant_id,),
                ).fetchall()
                alloc_rows = [
                    dict(row)
                    for row in conn.execute(
                        "SELECT sku, quantity, status FROM allocations "
                        "WHERE tenant_id = ?",
                        (tenant_id,),
                    ).fetchall()
                ]
                bo_rows = [
                    dict(row)
                    for row in conn.execute(
                        "SELECT id, remaining_qty, status, created_at FROM backorders "
                        "WHERE tenant_id = ?",
                        (tenant_id,),
                    ).fetchall()
                ]
            else:
                inv_rows = conn.execute(
                    "SELECT sku, quantity FROM inventory"
                ).fetchall()
                alloc_rows = [
                    dict(row)
                    for row in conn.execute(
                        "SELECT sku, quantity, status FROM allocations"
                    ).fetchall()
                ]
                bo_rows = [
                    dict(row)
                    for row in conn.execute(
                        "SELECT id, remaining_qty, status, created_at FROM backorders"
                    ).fetchall()
                ]

        total_on_hand = sum(int(row["quantity"]) for row in inv_rows)
        alloc_by_status = summarize_allocation_statuses(alloc_rows)
        allocated_units = alloc_by_status.get("reserved", 0) + alloc_by_status.get(
            "fulfilled", 0
        )
        pending_bo_units = sum(
            int(row["remaining_qty"])
            for row in bo_rows
            if row["status"] == "pending"
        )
        kpi = compute_fill_rate(allocated_units, pending_bo_units)
        turn_ratio = compute_inventory_turn_ratio(
            alloc_by_status.get("fulfilled", 0), total_on_hand
        )
        aging = compute_backorder_aging(bo_rows, now_dt=moment)
        open_bo = sum(1 for row in bo_rows if row["status"] == "pending")
        open_alerts = len(
            self.alerts.list_alerts(tenant_id=tenant_id, unacknowledged_only=True)
        )
        q_counts = queue.status_counts(self.store)
        wh_counts = self.webhooks.status_counts()
        stale_counts = self.staleness.summary_counts(
            tenant_id=tenant_id, now_dt=moment
        )
        dlq_count = len(
            [
                row
                for row in self.dlq.pending()
                if tenant_id is None or row["tenant_id"] == tenant_id
            ]
        )

        sections = [
            build_section(
                "Inventory & Fulfilment",
                {
                    "sku_count": len(inv_rows),
                    "total_on_hand": total_on_hand,
                    "fill_rate_pct": kpi.fill_rate_pct,
                    "inventory_turn_ratio": turn_ratio,
                },
            ),
            build_section(
                "Backorders & Queue",
                {
                    "open_backorders": open_bo,
                    "dlq_pending": dlq_count,
                    "journal_entries": journal.count(self.store),
                },
            ),
            build_section(
                "Health & Alerts",
                {
                    "open_alerts": open_alerts,
                    "feeds_stale": stale_counts.get("stale", 0),
                    "feeds_degraded": stale_counts.get("degraded", 0),
                },
            ),
        ]

        return OperationalDigest(
            tenant_id=tenant_id,
            generated_at=generated_at,
            inventory_skus=len(inv_rows),
            total_on_hand=total_on_hand,
            fill_rate_pct=kpi.fill_rate_pct,
            inventory_turn_ratio=turn_ratio,
            open_backorders=open_bo,
            open_alerts=open_alerts,
            queue_counts=q_counts,
            webhook_counts=wh_counts,
            staleness_counts=stale_counts,
            allocation_units_by_status=alloc_by_status,
            backorder_aging={
                "under_1h": aging.under_1h,
                "one_to_24h": aging.one_to_24h,
                "over_24h": aging.over_24h,
            },
            sections=sections,
        )
