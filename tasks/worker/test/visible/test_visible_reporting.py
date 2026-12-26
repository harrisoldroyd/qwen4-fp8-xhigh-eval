import json
from datetime import datetime, timedelta, timezone

from worker.collectors.metrics_collector import MetricsCollector
from worker.collectors.staleness import StalenessTracker
from worker.inventory import InventoryService
from worker.processors.enrichment import EnrichmentService
from worker.reporting import (
    AuditReportBuilder,
    DigestBuilder,
    InventoryReconciler,
    PrometheusFormatter,
    ReportRetentionCatalog,
    SummaryExporter,
    compute_fill_rate,
    format_cents,
    render_ascii_table,
    render_markdown_table,
)


def test_exporters_csv_ndjson_markdown_and_retention(store, tmp_path):
    t0 = datetime(2026, 6, 1, 14, 0, 0, tzinfo=timezone.utc)
    inv = InventoryService(store)
    inv.set_stock("acme", "SKU-1", 30, version=2)
    inv.set_stock("acme", "SKU-2", 15, version=1)

    enrichment = EnrichmentService(store)
    enrichment.catalog.upsert(
        "acme", "SKU-1", unit_cost_cents=1000, hs_code="8471.30"
    )
    enrichment.enrich_order_line(
        "acme",
        "ord-r-1",
        "SKU-1",
        2,
        destination_region="EU-WEST",
        now_dt=t0,
    )

    exporter = SummaryExporter(store)
    csv_out = exporter.export_csv("acme", destination=tmp_path / "daily.csv", now_dt=t0)
    assert "SKU-1,30,2,1000,USD" in csv_out
    assert (tmp_path / "daily.csv").is_file()

    ndjson_out = exporter.export_ndjson("acme", now_dt=t0)
    parsed = [json.loads(line) for line in ndjson_out.strip().splitlines()]
    assert [row["sku"] for row in parsed] == ["SKU-1", "SKU-2"]

    md_out = exporter.export_markdown("acme", now_dt=t0)
    assert "# Fulfilment Daily Summary — acme" in md_out
    assert "SKU-1" in md_out

    archives = ReportRetentionCatalog(store)
    assert len(archives.list_archives("acme")) == 3
    purged = archives.purge_expired(now_dt=t0 + timedelta(days=45))
    assert purged == 3


def test_audit_report_reconciliation_digest_and_prometheus(store):
    t0 = datetime(2026, 6, 1, 15, 0, 0, tzinfo=timezone.utc)
    inv = InventoryService(store)
    inv.set_stock("acme", "SKU-R", 50, version=1)
    enrichment = EnrichmentService(store)
    enrichment.upsert_lot_stock(
        "acme", "SKU-R", "WH-EU-1", 50, lot_code="LOT-1", now_dt=t0
    )
    enrichment.catalog.upsert(
        "acme", "SKU-R", unit_cost_cents=2000, hs_code="8471.30"
    )
    enrichment.enrich_order_line(
        "acme", "ord-a-1", "SKU-R", 3, destination_region="EU-WEST", now_dt=t0
    )

    rec = InventoryReconciler(store).reconcile_tenant("acme")
    assert rec["status"] == "ok"
    assert rec["discrepancy_count"] == 0

    builder = AuditReportBuilder(store)
    report = builder.build_tenant_report("acme", region_override="EU-WEST", now_dt=t0)
    assert report.status == "balanced"
    assert report.variance_cents == 0
    assert format_cents(report.recorded_total_cents) == "USD 72.90"

    StalenessTracker(store).record_poll_success("acme", "api", items_received=2, now_dt=t0)
    digest = DigestBuilder(store).build(tenant_id="acme", now_dt=t0)
    assert digest.inventory_skus == 1
    assert digest.total_on_hand == 50
    assert compute_fill_rate(8, 2).fill_rate_pct == 80.0
    assert "SKU" in render_ascii_table(["SKU", "Qty"], [["SKU-R", 50]])
    assert "| SKU | Qty |" in render_markdown_table(["SKU", "Qty"], [["SKU-R", 50]])

    metrics = MetricsCollector()
    metrics.record("sync_ms", 12.5, tenant_id="acme", now_dt=t0)
    metrics.increment("sync_runs", 1, tenant_id="acme")
    prom_text = PrometheusFormatter(store, metrics=metrics).render(now_dt=t0)
    assert "# TYPE worker_queue_messages gauge" in prom_text
    assert 'worker_feed_age_seconds{source="api",status="fresh",tenant="acme"}' in prom_text
    assert 'worker_collector_counter_total{name="sync_runs",tenant="acme"} 1' in prom_text
