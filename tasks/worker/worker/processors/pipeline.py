"""End-to-end ingestion, enrichment, backorder and SLA health pipeline."""

from __future__ import annotations

from .. import clock
from ..allocation import AllocationService
from ..collectors.metrics_collector import MetricsCollector
from ..collectors.staleness import StalenessTracker
from ..config import WorkerConfig
from ..deadletter import DeadLetterQueue
from ..idempotency import IdempotencyStore
from ..inventory import InventoryService
from .alerting import AlertEvaluator
from .backorder import BackorderPlanner
from .batcher import MicroBatcher
from .enrichment import EnrichmentService
from .normalizer import Normalizer
from .sla_policy import SLAPolicyRegistry


class IngestionPipeline:
    """Coordinates supplier ingestion, order enrichment, split fulfilment and alerting."""

    def __init__(
        self,
        store,
        config: WorkerConfig | None = None,
        *,
        inventory: InventoryService | None = None,
        allocator: AllocationService | None = None,
        metrics: MetricsCollector | None = None,
    ):
        self.store = store
        self.config = config or WorkerConfig()
        self.normalizer = Normalizer()
        self.inventory = inventory or InventoryService(store, self.config)
        self.idempotency = IdempotencyStore(store)
        self.allocator = allocator or AllocationService(
            store, self.inventory, self.idempotency
        )
        self.enrichment = EnrichmentService(store, normalizer=self.normalizer)
        self.backorders = BackorderPlanner(store, self.inventory, self.allocator)
        self.sla_policies = SLAPolicyRegistry(self.config)
        self.alerts = AlertEvaluator(store, self.config)
        self.staleness = StalenessTracker(store, self.config)
        self.metrics = metrics or MetricsCollector(self.config)
        self.dlq = DeadLetterQueue(store, max_redrives=self.config.max_dlq_redrives)
        self.batcher = MicroBatcher(
            self._flush_feed_rows,
            max_batch_size=self.config.collector_batch_size,
            max_age_seconds=self.config.collector_batch_max_age_seconds,
        )

    def _flush_feed_rows(self, tenant_id: str, rows: list, now_dt) -> dict:
        return self.inventory.sync_rows(tenant_id, rows, now_dt=now_dt)

    def ingest_records(
        self,
        tenant_id: str,
        records: list[dict],
        *,
        source_id: str = "pipeline",
        flush: bool = True,
        now_dt=None,
    ) -> dict:
        """Normalize, batch and commit raw supplier feed dictionaries."""

        moment = now_dt or clock.now()
        started = clock.now()
        updated = 0
        for raw in records:
            row = self.normalizer.normalize_feed_record(raw)
            flushed = self.batcher.add(tenant_id, row, now_dt=moment)
            if flushed is not None:
                updated += int(flushed.get("updated", 0))
        if flush:
            tail = self.batcher.flush(tenant_id, now_dt=moment)
            updated += int(tail.get("updated", 0))
        self.staleness.record_poll_success(
            tenant_id, source_id, items_received=len(records), now_dt=moment
        )
        elapsed_ms = max(0.0, (clock.now() - started).total_seconds() * 1000.0)
        self.metrics.record(
            "pipeline.ingest_ms", elapsed_ms, tenant_id=tenant_id, now_dt=moment
        )
        self.metrics.increment(
            "pipeline.records_ingested", len(records), tenant_id=tenant_id
        )
        return {
            "tenant_id": tenant_id,
            "received": len(records),
            "updated": updated,
            "pending": self.batcher.pending_count(tenant_id),
        }

    def process_order(
        self,
        tenant_id: str,
        order_id: str,
        sku: str,
        quantity: int,
        idem_key: str,
        *,
        destination_region: str = "US-EAST",
        expedited: bool = False,
        now_dt=None,
    ) -> dict:
        """Enrich an order line and allocate or split-plan its inventory."""

        moment = now_dt or clock.now()
        canonical_sku = self.normalizer.normalize_sku(sku)
        enriched = self.enrichment.enrich_order_line(
            tenant_id,
            order_id,
            canonical_sku,
            quantity,
            destination_region=destination_region,
            expedited=expedited,
            now_dt=moment,
        )
        plan = self.backorders.plan_order(
            tenant_id,
            order_id,
            canonical_sku,
            quantity,
            idem_key,
            now_dt=moment,
        )
        self.metrics.increment("pipeline.orders_processed", 1, tenant_id=tenant_id)
        return {
            "tenant_id": tenant_id,
            "order_id": order_id,
            "sku": canonical_sku,
            "warehouse_zone": enriched.routing.warehouse_zone,
            "carrier_service": enriched.routing.carrier_service,
            "total_cents": enriched.valuation.total_cents,
            "allocated_qty": plan.allocated_qty,
            "backordered_qty": plan.backordered_qty,
            "status": plan.status,
        }

    def evaluate_tenant_health(self, tenant_id: str, now_dt=None) -> dict:
        """Collect staleness, DLQ depth and latency metrics and evaluate alert rules."""

        moment = now_dt or clock.now()
        policy = self.sla_policies.get(tenant_id)
        feeds = self.staleness.list_status(
            tenant_id=tenant_id,
            warning_seconds=policy.staleness_warning_seconds,
            critical_seconds=policy.staleness_critical_seconds,
            now_dt=moment,
        )
        max_age = max((item.age_seconds for item in feeds), default=0.0)
        dlq_depth = len(
            [row for row in self.dlq.pending() if row["tenant_id"] == tenant_id]
        )
        p95 = self.metrics.percentile(
            "pipeline.ingest_ms", 95.0, tenant_id=tenant_id, now_dt=moment
        )
        observations = {
            "feed_age_seconds": max_age,
            "dlq_depth": float(dlq_depth),
            "p95_latency_ms": p95,
        }
        fired = self.alerts.evaluate(tenant_id, observations, now_dt=moment)
        return {
            "tenant_id": tenant_id,
            "observations": observations,
            "alerts_fired": len(fired),
            "alerts": [
                {
                    "id": item.alert_id,
                    "rule_name": item.rule_name,
                    "severity": item.severity,
                    "message": item.message,
                }
                for item in fired
            ],
        }
