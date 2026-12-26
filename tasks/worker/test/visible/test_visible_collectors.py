import json
from datetime import datetime, timedelta, timezone

from worker.collectors import (
    CheckpointStore,
    ChecksumLedger,
    CollectorPoller,
    FileDropCollector,
    HttpFeedCollector,
    HttpFeedResponse,
    MetricsCollector,
    StalenessTracker,
    build_manifest_payload,
    file_sha256,
    parse_manifest_text,
    validate_drop_package,
)
from worker.config import WorkerConfig
from worker.inventory import InventoryService


def test_http_feed_collector_pagination_and_etag_caching(store):
    t0 = datetime(2026, 6, 1, 10, 0, 0, tzinfo=timezone.utc)
    seen_headers: list[dict[str, str]] = []

    def transport(_tenant_id, cursor, headers):
        seen_headers.append(dict(headers))
        if headers.get("If-None-Match") == '"etag-final"':
            return HttpFeedResponse(status_code=304)
        if cursor is None:
            return HttpFeedResponse(
                status_code=200,
                items=[
                    {"sku": "sku-a", "quantity": 12, "version": 1},
                    {"sku": "sku-b", "quantity": 8, "version": 1},
                ],
                next_cursor="page-2",
                etag='"etag-p1"',
                has_more=True,
            )
        return HttpFeedResponse(
            status_code=200,
            items=[{"sku": "sku-c", "quantity": 5, "version": 1}],
            next_cursor="page-3",
            etag='"etag-final"',
            has_more=False,
        )

    inv = InventoryService(store)
    collector = HttpFeedCollector(
        store,
        "supplier-api",
        inventory=inv,
        transport=transport,
    )
    summary = collector.poll_all("acme", now_dt=t0)
    assert summary["pages"] == 2
    assert summary["items"] == 3
    assert inv.get_stock("acme", "SKU-A") == 12
    assert inv.get_stock("acme", "SKU-B") == 8
    assert inv.get_stock("acme", "SKU-C") == 5

    cp = CheckpointStore(store).load("acme", "supplier-api")
    assert cp is not None
    assert cp.cursor == "page-3"
    assert cp.etag == '"etag-final"'
    assert cp.items_seen == 3

    second = collector.poll_once("acme", now_dt=t0 + timedelta(minutes=1))
    assert second["status"] == "not_modified"
    assert seen_headers[-1]["If-None-Match"] == '"etag-final"'


def test_file_drop_collector_checksum_dedupe_and_manifest(store, tmp_path):
    t0 = datetime(2026, 6, 1, 11, 0, 0, tzinfo=timezone.utc)
    drop_dir = tmp_path / "incoming"
    archive_dir = tmp_path / "archive"
    drop_dir.mkdir()
    csv_file = drop_dir / "batch_001.csv"
    csv_file.write_text(
        "sku,quantity,version,description\n"
        "SKU-10,25,1,Standard fastener\n"
        "SKU-11,40,1,Steel bracket\n",
        encoding="utf-8",
    )
    manifest_payload = build_manifest_payload(
        supplier_id="sup-1",
        batch_id="b-001",
        csv_path=csv_file,
        row_count=2,
    )
    (drop_dir / "batch_001.manifest.json").write_text(
        json.dumps(manifest_payload), encoding="utf-8"
    )
    parsed_kv = parse_manifest_text(
        "supplier_id=sup-1\nbatch_id=b-001\nfilename=batch_001.csv\nexpected_rows=2\n",
        format_kind="kv",
    )
    assert validate_drop_package(csv_file, parsed_kv, actual_rows=2)["verified"] is True

    inv = InventoryService(store)
    collector = FileDropCollector(store, "erp-drop", inventory=inv)
    first = collector.poll_directory(
        "acme", drop_dir, archive_dir=archive_dir, now_dt=t0
    )
    assert first["processed"] == 1
    assert first["updated"] == 2
    assert inv.get_stock("acme", "SKU-10") == 25
    assert inv.get_stock("acme", "SKU-11") == 40
    assert (archive_dir / "batch_001.csv").is_file()

    # Re-dropping identical content is skipped by checksum ledger.
    (drop_dir / "batch_001_copy.csv").write_bytes(
        (archive_dir / "batch_001.csv").read_bytes()
    )
    second = collector.poll_directory("acme", drop_dir, now_dt=t0 + timedelta(minutes=5))
    assert second["duplicates"] == 1
    assert second["processed"] == 0
    assert ChecksumLedger(store).is_ingested(
        "acme", file_sha256(archive_dir / "batch_001.csv")
    )


def test_staleness_metrics_and_poller_cycle(store, tmp_path):
    t0 = datetime(2026, 6, 1, 12, 0, 0, tzinfo=timezone.utc)
    cfg = WorkerConfig(staleness_warning_seconds=300, staleness_critical_seconds=900)
    tracker = StalenessTracker(store, cfg)
    tracker.record_poll_success("acme", "feed-1", items_received=5, now_dt=t0)

    assert tracker.evaluate("acme", "feed-1", now_dt=t0 + timedelta(seconds=60)).status == "fresh"
    assert tracker.evaluate("acme", "feed-1", now_dt=t0 + timedelta(seconds=400)).status == "degraded"
    assert tracker.evaluate("acme", "feed-1", now_dt=t0 + timedelta(seconds=1000)).status == "stale"

    metrics = MetricsCollector(cfg)
    for idx, val in enumerate([10.0, 20.0, 30.0, 40.0, 50.0]):
        metrics.record(
            "ingest_ms",
            val,
            tenant_id="acme",
            now_dt=t0 + timedelta(seconds=idx),
        )
    metrics.increment("rows_total", 5, tenant_id="acme")
    metrics.set_gauge("queue_depth", 3.0, tenant_id="acme")
    summary = metrics.summary("ingest_ms", tenant_id="acme", now_dt=t0 + timedelta(seconds=10))
    assert summary.count == 5
    assert summary.min_value == 10.0
    assert summary.max_value == 50.0
    assert summary.mean_value == 30.0
    assert metrics.counter_value("rows_total", tenant_id="acme") == 5
    assert metrics.gauge_value("queue_depth", tenant_id="acme") == 3.0

    drop_dir = tmp_path / "poller_drop"
    drop_dir.mkdir()
    (drop_dir / "d1.csv").write_text("sku,quantity,version\nSKU-P,9,1\n", encoding="utf-8")
    poller = CollectorPoller(store, config=cfg, staleness=tracker, metrics=metrics)
    poller.register_file_drop(
        "acme",
        FileDropCollector(store, "drop-src", config=cfg, metrics=metrics, staleness=tracker),
        drop_dir,
        interval_seconds=60,
    )
    report1 = poller.run_due(now_dt=t0)
    assert report1.polled == 1
    assert report1.items_ingested == 1
    report2 = poller.run_due(now_dt=t0 + timedelta(seconds=10))
    assert report2.skipped == 1
