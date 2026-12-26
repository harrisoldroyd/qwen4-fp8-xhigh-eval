from datetime import datetime, timedelta, timezone

from worker.allocation import AllocationService
from worker.idempotency import IdempotencyStore
from worker.inventory import InventoryService
from worker.processors import (
    AlertEvaluator,
    AlertRule,
    BackorderPlanner,
    EnrichmentService,
    IngestionPipeline,
    MicroBatcher,
    Normalizer,
    RoutingRuleEngine,
    SLAPolicy,
    SLAPolicyRegistry,
    SkuCatalogStore,
    TariffSchedule,
)


def test_normalizer_tariff_catalog_and_routing(store):
    norm = Normalizer({"vendor-a": "SKU-CANON-1"})
    assert norm.normalize_sku("  vendor-a  ") == "SKU-CANON-1"
    assert norm.to_grams("2.5", "kg") == 2500
    assert norm.convert_to_usd_cents(1000, "EUR") == 1080
    row = norm.normalize_feed_record(
        {"sku": "vendor-a", "quantity": 3, "version": 2, "uom": "case", "case_pack": 12}
    )
    assert row.sku == "SKU-CANON-1"
    assert row.quantity == 36

    catalog = SkuCatalogStore(store, normalizer=norm)
    catalog.upsert(
        "acme",
        "SKU-CANON-1",
        description="Industrial sensor",
        unit_weight_grams=500,
        unit_cost_cents=1000,
        hs_code="8471.30",
    )
    entry = catalog.get("acme", "SKU-CANON-1")
    assert entry is not None
    assert entry.unit_cost_cents == 1000

    tariffs = TariffSchedule()
    val = tariffs.calculate_line_valuation(
        unit_cost_cents=1000, quantity=2, hs_code="8471.30", region="EU-WEST"
    )
    assert val.subtotal_cents == 2000
    assert val.duty_cents == 0
    assert val.tax_cents == 400
    assert val.handling_cents == 30
    assert val.total_cents == 2430

    router = RoutingRuleEngine()
    decision = router.select_route(
        destination_region="US-EAST",
        total_weight_grams=1500,
        hazard_class="lithium",
    )
    assert decision.warehouse_zone == "WH-EAST-1"
    assert decision.carrier_service == "ground_hazmat"


def test_enrichment_named_lot_upsert_and_batcher(store):
    t0 = datetime(2026, 6, 1, 9, 0, 0, tzinfo=timezone.utc)
    enrichment = EnrichmentService(store)
    enrichment.upsert_lot_stock(
        "acme", "SKU-1", "WH-EAST-1", 40, lot_code="LOT-2026-A", now_dt=t0
    )
    enrichment.upsert_lot_stock(
        "acme", "SKU-1", "WH-EAST-1", 55, lot_code="LOT-2026-A", now_dt=t0
    )
    assert enrichment.get_zone_stock("acme", "SKU-1") == {"WH-EAST-1": 55}
    assert enrichment.total_lot_stock("acme", "SKU-1") == 55

    flushed_batches: list[tuple[str, int]] = []

    def on_flush(tenant_id, items, _moment):
        flushed_batches.append((tenant_id, len(items)))
        return {"updated": len(items)}

    batcher = MicroBatcher(on_flush, max_batch_size=3, max_age_seconds=10.0)
    assert batcher.add("acme", "i1", now_dt=t0) is None
    assert batcher.add("acme", "i2", now_dt=t0) is None
    res = batcher.add("acme", "i3", now_dt=t0)
    assert res == {"updated": 3}
    assert flushed_batches == [("acme", 3)]


def test_backorder_split_plan_fulfill_and_clean_cancel(store):
    t0 = datetime(2026, 6, 1, 10, 0, 0, tzinfo=timezone.utc)
    inv = InventoryService(store)
    inv.set_stock("acme", "SKU-BO", 4, version=1)
    alloc = AllocationService(store, inv, IdempotencyStore(store))
    planner = BackorderPlanner(store, inv, alloc)

    plan = planner.plan_order("acme", "ord-bo-1", "SKU-BO", 10, "idem-bo-1", now_dt=t0)
    assert plan.status == "partial"
    assert plan.allocated_qty == 4
    assert plan.backordered_qty == 6
    assert inv.get_stock("acme", "SKU-BO") == 0

    inv.set_stock("acme", "SKU-BO", 10, version=2)
    wave = planner.fulfill_pending("acme", sku="SKU-BO", now_dt=t0 + timedelta(minutes=10))
    assert wave["fulfilled_backorders"] == 1
    assert wave["units_allocated"] == 6
    assert inv.get_stock("acme", "SKU-BO") == 4

    cancelled = planner.cancel_split_order("acme", "ord-bo-1", now_dt=t0 + timedelta(minutes=15))
    assert cancelled["released_splits"] == 2
    assert cancelled["released_units"] == 10
    assert inv.get_stock("acme", "SKU-BO") == 14


def test_alert_evaluator_single_tenant_cooldown_and_pipeline(store):
    t0 = datetime(2026, 6, 1, 12, 0, 0, tzinfo=timezone.utc)
    evaluator = AlertEvaluator(
        store,
        rules=[
            AlertRule(
                name="stale_feed",
                metric="feed_age_seconds",
                comparator="gte",
                threshold=600.0,
                severity="critical",
                cooldown_seconds=300,
            )
        ],
    )
    first = evaluator.evaluate("acme", {"feed_age_seconds": 900.0}, now_dt=t0)
    assert len(first) == 1
    suppressed = evaluator.evaluate(
        "acme", {"feed_age_seconds": 950.0}, now_dt=t0 + timedelta(seconds=120)
    )
    assert suppressed == []
    after_cd = evaluator.evaluate(
        "acme", {"feed_age_seconds": 1200.0}, now_dt=t0 + timedelta(seconds=305)
    )
    assert len(after_cd) == 1
    assert evaluator.acknowledge(first[0].alert_id) is True

    sla = SLAPolicyRegistry()
    sla.register(SLAPolicy(tenant_id="acme", min_fill_rate_pct=90.0))
    assert sla.evaluate_fill_rate("acme", 95, 100)["compliant"] is True

    pipeline = IngestionPipeline(store)
    pipeline.enrichment.catalog.upsert(
        "acme", "SKU-PIPE", unit_cost_cents=1000, hs_code="8471.30"
    )
    ingested = pipeline.ingest_records(
        "acme", [{"sku": "sku-pipe", "quantity": 20, "version": 1}], now_dt=t0
    )
    assert ingested["updated"] == 1
    order = pipeline.process_order(
        "acme", "ord-p-1", "SKU-PIPE", 5, "idem-p-1", now_dt=t0
    )
    assert order["status"] == "allocated"
    assert order["allocated_qty"] == 5
    health = pipeline.evaluate_tenant_health("acme", now_dt=t0)
    assert health["tenant_id"] == "acme"
