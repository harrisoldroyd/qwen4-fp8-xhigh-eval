"""Regression tests for audit defects d1-d15.

Each test targets one confirmed defect; every test fails against the unfixed
code and passes after the fix.
"""

import json
import threading
from datetime import datetime, timedelta, timezone

import pytest

from test.support import build_services, enqueue_message, seed_inventory
from worker import clock, queue
from worker.admin import AdminApp
from worker.allocation import AllocationService
from worker.config import WorkerConfig
from worker.consumer import Consumer
from worker.db import Store
from worker.deadletter import DeadLetterQueue
from worker.dedupe import DeliveryDedupe
from worker.errors import InsufficientStock, LeaseError
from worker.expiry import ExpirySweeper
from worker.idempotency import IdempotencyStore
from worker.inventory import InventoryService
from worker.lease import LeaseRegistry
from worker.processors.alerting import AlertEvaluator, AlertRule
from worker.processors.backorder import BackorderPlanner
from worker.reporting.audit_report import AuditReportBuilder
from worker.reporting.reconciliation import InventoryReconciler
from worker.snapshots import SnapshotService
from worker.web.dashboard import DashboardApp

T0 = datetime(2026, 6, 1, 12, 0, 0, tzinfo=timezone.utc)


def _make_store(tmp_path):
    store = Store(tmp_path / "regress.sqlite3")
    store.initialize()
    return store


# --- d1: dedupe window anchored at first-seen time, not produced_at ---------


def test_dedupe_window_anchored_at_first_observation(tmp_path):
    store = _make_store(tmp_path)
    dd = DeliveryDedupe(store, window_seconds=3600)
    produced_long_ago = T0 - timedelta(hours=5)

    assert dd.accept("t", "evt", produced_long_ago, T0) is True
    # 30 min after first observation: inside the window -> suppressed.
    assert dd.accept("t", "evt", produced_long_ago, T0 + timedelta(minutes=30)) is False
    # 70 min after first observation: outside the window -> accepted again.
    assert dd.accept("t", "evt", produced_long_ago, T0 + timedelta(minutes=70)) is True


# --- d2: retries of the same message are not suppressed as duplicates -------


def test_retry_of_failed_message_is_not_suppressed_as_duplicate(tmp_path):
    store = _make_store(tmp_path)
    cfg = WorkerConfig(max_attempts=3, dedupe_window_seconds=3600)
    inv = InventoryService(store, cfg)
    inv.set_stock("acme", "SKU-1", 5, version=1)
    alloc = AllocationService(store, inv, IdempotencyStore(store))
    consumer = Consumer(store, cfg, inventory=inv, allocator=alloc)

    payload = {
        "tenant_id": "acme",
        "order_id": "ord-1",
        "lines": [{"sku": "SKU-1", "quantity": 999}],
        "event_id": "evt-1",
        "produced_at": T0.isoformat(),
    }
    enqueue_message(store, "msg-1", tenant_id="acme", kind="allocation", payload=payload, now_dt=T0)

    first = consumer.process_one("w1", now_dt=T0)
    assert first.status == "retrying"

    with store.transaction() as conn:
        conn.execute(
            "UPDATE messages SET available_at = ? WHERE message_id = 'msg-1'",
            (clock.timestamp(T0 + timedelta(seconds=1)),),
        )
    second = consumer.process_one("w1", now_dt=T0 + timedelta(seconds=1))
    assert second.status == "retrying"
    assert queue.get(store, "msg-1")["status"] == "ready"


def test_genuine_duplicate_delivery_is_still_suppressed(tmp_path):
    store = _make_store(tmp_path)
    cfg = WorkerConfig(dedupe_window_seconds=3600)
    inv = InventoryService(store, cfg)
    inv.set_stock("acme", "SKU-1", 5, version=1)
    alloc = AllocationService(store, inv, IdempotencyStore(store))
    consumer = Consumer(store, cfg, inventory=inv, allocator=alloc)

    payload = {
        "tenant_id": "acme",
        "order_id": "ord-1",
        "lines": [{"sku": "SKU-1", "quantity": 1}],
        "event_id": "evt-1",
        "produced_at": T0.isoformat(),
    }
    enqueue_message(store, "msg-a", tenant_id="acme", kind="allocation", payload=payload, now_dt=T0)
    first = consumer.process_one("w1", now_dt=T0)
    assert first.status == "processed"

    enqueue_message(
        store,
        "msg-b",
        tenant_id="acme",
        kind="allocation",
        payload=payload,
        now_dt=T0 + timedelta(minutes=10),
    )
    second = consumer.process_one("w1", now_dt=T0 + timedelta(minutes=10))
    assert second.status == "duplicate"
    assert inv.get_stock("acme", "SKU-1") == 4


# --- d3: dashboard API cache is scoped per tenant ---------------------------


def test_dashboard_api_cache_does_not_leak_across_tenants(tmp_path):
    store = _make_store(tmp_path)
    cfg = WorkerConfig(dashboard_cache_ttl_seconds=30)
    inv = InventoryService(store, cfg)
    inv.set_stock("acme", "SKU-A", 100, version=1)
    inv.set_stock("globex", "SKU-B", 777, version=1)
    app = DashboardApp(store, token="admin-secret", config=cfg)
    admin = {"Authorization": "Bearer admin-secret"}

    r1 = app.handle("GET", "/api/reports?tenant=acme", headers=admin, now_dt=T0)
    r2 = app.handle(
        "GET", "/api/reports?tenant=globex", headers=admin, now_dt=T0 + timedelta(seconds=5)
    )
    assert json.loads(r1.body)["digest"]["total_on_hand"] == 100
    assert json.loads(r2.body)["digest"]["total_on_hand"] == 777


# --- d4: /admin/dlq requires bearer auth ------------------------------------


def test_admin_dlq_requires_authentication(tmp_path):
    store = _make_store(tmp_path)
    with store.transaction() as conn:
        conn.execute(
            "INSERT INTO dead_letters (message_id, tenant_id, payload, error, attempts, "
            "redrive_count, created_at, redriven) VALUES (?, ?, ?, ?, ?, 0, ?, 0)",
            ("m1", "secret-tenant", "{}", "boom", 3, "2026-06-01T12:00:00"),
        )
    app = AdminApp(store, token="tok")
    status, body = app.handle("GET", "/admin/dlq", {})
    assert status == 401
    assert body == {"error": "unauthorized"}
    status, body = app.handle("GET", "/admin/dlq", {"Authorization": "Bearer tok"})
    assert status == 200


# --- d5: idempotent replay does not reserve stock twice ---------------------


def test_idempotent_replay_does_not_double_reserve(tmp_path):
    store = _make_store(tmp_path)
    seed_inventory(store, quantity=10)
    services = build_services(store)

    first = services.allocator.allocate(
        "t1", "order-1", [{"sku": "SKU-1", "quantity": 3}], "idem-1"
    )
    second = services.allocator.allocate(
        "t1", "order-1", [{"sku": "SKU-1", "quantity": 3}], "idem-1"
    )

    assert second == first
    assert services.inventory.get_stock("t1", "SKU-1") == 7
    with store.read() as conn:
        rows = conn.execute(
            "SELECT COUNT(*) AS n FROM allocations WHERE tenant_id = 't1'"
        ).fetchone()
    assert rows["n"] == 1


# --- d6: concurrent reservations cannot oversell ----------------------------


def test_concurrent_reserve_cannot_oversell(tmp_path):
    store = _make_store(tmp_path)
    inv = InventoryService(store)
    inv.set_stock("acme", "SKU-1", 10, version=1)

    results = []
    barrier = threading.Barrier(2)

    def worker():
        barrier.wait()
        try:
            inv.reserve_stock("acme", "SKU-1", 10)
            results.append("ok")
        except InsufficientStock:
            results.append("rejected")

    threads = [threading.Thread(target=worker) for _ in range(2)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()

    assert sorted(results) == ["ok", "rejected"]
    assert inv.get_stock("acme", "SKU-1") == 0


# --- d7: expiry sweep does not double-credit stale rows ---------------------


def test_expiry_sweep_skips_rows_released_after_read(tmp_path):
    store = _make_store(tmp_path)
    cfg = WorkerConfig(expiry_ttl_seconds=3600)
    inv = InventoryService(store, cfg)
    inv.set_stock("acme", "SKU-1", 10, version=1)
    alloc = AllocationService(store, inv, IdempotencyStore(store))
    sweeper = ExpirySweeper(store, inv, cfg)

    alloc.allocate("acme", "old-1", [{"sku": "SKU-1", "quantity": 2}], "idem-1", now_dt=T0)
    with store.transaction() as conn:
        conn.execute(
            "UPDATE allocations SET created_at = ?",
            (clock.timestamp(T0 - timedelta(hours=2)),),
        )

    # Interleaving: sweep reads candidate rows, a cancel releases them first.
    with store.read() as conn:
        rows = [
            dict(r)
            for r in conn.execute(
                "SELECT id, tenant_id, sku, quantity FROM allocations "
                "WHERE tenant_id = 'acme' AND status = 'reserved' "
                "AND created_at <= ? ORDER BY id",
                (clock.timestamp(T0 - timedelta(hours=1)),),
            ).fetchall()
        ]
    alloc.cancel_order("acme", "old-1")
    assert inv.get_stock("acme", "SKU-1") == 10

    with store.transaction() as conn:
        for row in rows:
            assert sweeper._release(conn, row) is False
    inv.invalidate("acme")
    assert inv.get_stock("acme", "SKU-1") == 10


# --- d8: concurrent cancels credit stock once -------------------------------

def test_concurrent_cancel_credits_stock_once(tmp_path, monkeypatch):
    store = _make_store(tmp_path)
    inv = InventoryService(store)
    inv.set_stock("acme", "SKU-1", 10, version=1)
    alloc = AllocationService(store, inv, IdempotencyStore(store))
    alloc.allocate("acme", "ord-1", [{"sku": "SKU-1", "quantity": 4}], "idem-1", now_dt=T0)

    # Force the interleaving the race requires: both cancels must read the
    # reserved rows before either credits stock.
    barrier = threading.Barrier(2)
    original_release = inv.release_stock

    def synchronized_release(tenant_id, sku, quantity):
        barrier.wait()
        return original_release(tenant_id, sku, quantity)

    monkeypatch.setattr(inv, "release_stock", synchronized_release)

    results = []

    def cancel():
        results.append(alloc.cancel_order("acme", "ord-1"))

    threads = [threading.Thread(target=cancel) for _ in range(2)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()

    assert sum(r["released"] for r in results) == 1
    assert inv.get_stock("acme", "SKU-1") == 10


# --- d9: stale snapshot cannot overwrite a newer published snapshot ---------


def test_stale_snapshot_commit_is_rejected(tmp_path):
    store = _make_store(tmp_path)
    cfg = WorkerConfig(lease_seconds=60)
    inv = InventoryService(store, cfg)
    inv.set_stock("acme", "SKU-1", 5, version=1)
    leases = LeaseRegistry(store)
    svc = SnapshotService(store, inv, leases, cfg)
    staging = tmp_path / "staging"

    ctx_a = svc.begin_snapshot("acme", "worker-A", staging_dir=staging, now_dt=T0)

    t1 = T0 + timedelta(seconds=120)
    leases.acquire_fenced("snapshot:acme", "worker-B", ttl_seconds=60, now_dt=t1)
    inv.set_stock("acme", "SKU-1", 99, version=2)
    ctx_b = svc.begin_snapshot("acme", "worker-B", staging_dir=staging, now_dt=t1)
    svc.commit_snapshot(ctx_b, now_dt=t1)
    assert svc.latest("acme")["items"] == {"SKU-1": 99}

    with pytest.raises(LeaseError):
        svc.commit_snapshot(ctx_a, now_dt=t1)
    assert svc.latest("acme")["items"] == {"SKU-1": 99}


# --- d10: dead-letter redrive is bounded ------------------------------------


def test_dead_letter_redrive_is_bounded(tmp_path):
    store = _make_store(tmp_path)
    cfg = WorkerConfig(max_attempts=1, dlq_retention_seconds=0, max_dlq_redrives=2)
    inv = InventoryService(store, cfg)
    inv.set_stock("acme", "SKU-1", 5, version=1)
    alloc = AllocationService(store, inv, IdempotencyStore(store))
    consumer = Consumer(store, cfg, inventory=inv, allocator=alloc)
    dlq = DeadLetterQueue(store, max_redrives=2)

    payload = {"tenant_id": "acme", "order_id": "o1", "lines": [{"sku": "SKU-1", "quantity": 999}]}
    enqueue_message(store, "m1", tenant_id="acme", kind="allocation", payload=payload, now_dt=T0)

    for cycle in range(6):
        consumer.process_one("w1", now_dt=T0 + timedelta(seconds=cycle))
        dlq.drain(now_dt=T0 + timedelta(seconds=cycle), retention_seconds=0)

    with store.read() as conn:
        rows = conn.execute(
            "SELECT COUNT(*) AS n FROM dead_letters WHERE message_id = 'm1'"
        ).fetchone()
    assert rows["n"] == 1
    assert queue.get(store, "m1")["status"] == "dead"


# --- d11: alert cooldown is per tenant --------------------------------------


def test_alert_cooldown_is_scoped_per_tenant(tmp_path):
    store = _make_store(tmp_path)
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

    acme = evaluator.evaluate("acme", {"feed_age_seconds": 900.0}, now_dt=T0)
    globex = evaluator.evaluate(
        "globex", {"feed_age_seconds": 900.0}, now_dt=T0 + timedelta(seconds=60)
    )
    assert len(acme) == 1
    assert len(globex) == 1

    suppressed = evaluator.evaluate(
        "acme", {"feed_age_seconds": 900.0}, now_dt=T0 + timedelta(seconds=120)
    )
    assert suppressed == []
    after = evaluator.evaluate(
        "acme", {"feed_age_seconds": 900.0}, now_dt=T0 + timedelta(seconds=400)
    )
    assert len(after) == 1


# --- d12: audit expected totals use Decimal half-up -------------------------


def test_audit_expected_total_matches_decimal_valuation(tmp_path):
    store = _make_store(tmp_path)
    inv = InventoryService(store)
    inv.set_stock("acme", "SKU-C1", 50, version=1)
    from worker.processors.enrichment import EnrichmentService

    enrichment = EnrichmentService(store)
    enrichment.catalog.upsert("acme", "SKU-C1", unit_cost_cents=1, hs_code="3926.90")
    enrichment.enrich_order_line(
        "acme", "ord-1", "SKU-C1", 8, destination_region="US-EAST", now_dt=T0
    )

    builder = AuditReportBuilder(store)
    report = builder.build_tenant_report("acme", region_override="US-EAST", now_dt=T0)
    assert report.variance_cents == 0
    assert report.status == "balanced"


# --- d13: reconciliation reads the snapshot payload key ---------------------


def test_reconciliation_reads_snapshot_items(tmp_path):
    store = _make_store(tmp_path)
    inv = InventoryService(store)
    inv.set_stock("acme", "SKU-1", 5, version=1)
    svc = SnapshotService(store, inv, LeaseRegistry(store))
    svc.publish_snapshot(
        "acme", "w1", staging_dir=tmp_path / "staging", now_dt=T0
    )

    rec = InventoryReconciler(store).reconcile_tenant("acme")
    assert rec["lines"][0]["snapshot_qty"] == 5


# --- d14: dashboard HTML requires authentication ----------------------------


def test_dashboard_html_requires_authentication(tmp_path):
    store = _make_store(tmp_path)
    inv = InventoryService(store)
    inv.set_stock("secret-corp", "SKU-SECRET", 999, version=1)
    app = DashboardApp(store, token="t")

    unauth = app.handle("GET", "/")
    assert unauth.status_code == 401
    assert b"secret-corp" not in unauth.body

    authed = app.handle("GET", "/", headers={"Authorization": "Bearer t"})
    assert authed.status_code == 200
    assert b"secret-corp" in authed.body


# --- d15: backorder planning uses fresh DB stock, not a stale cache ---------


def test_backorder_plan_uses_fresh_stock_after_external_change(tmp_path):
    store = _make_store(tmp_path)
    inv_a = InventoryService(store)
    inv_a.set_stock("acme", "SKU-1", 10, version=1)
    assert inv_a.get_stock("acme", "SKU-1") == 10  # populates the cache

    # A second process/service lowers the stock; inv_a's cache is now stale.
    inv_b = InventoryService(store)
    inv_b.set_stock("acme", "SKU-1", 2, version=2)

    planner = BackorderPlanner(
        store, inv_a, AllocationService(store, inv_a, IdempotencyStore(store))
    )
    plan = planner.plan_order(
        "acme", "ord-1", "SKU-1", 5, "idem-1", now_dt=T0
    )
    assert plan.status == "partial"
    assert plan.allocated_qty == 2
    assert plan.backordered_qty == 3