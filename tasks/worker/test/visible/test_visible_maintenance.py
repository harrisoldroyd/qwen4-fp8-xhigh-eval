"""Background maintenance: idempotency compaction, reconciliation and journal pruning."""

from datetime import datetime, timedelta, timezone

from worker import journal
from worker.maintenance import (
    IdempotencyCompactor,
    JournalArchiver,
    RestockReconciler,
)
from test.support import build_services, journal_rows, seed_inventory


def test_compaction_and_reconciliation_basic(store):
    seed_inventory(store, tenant_id="t1", sku="SKU-1", quantity=10)
    services = build_services(store)
    t0 = datetime(2026, 6, 1, 10, 0, tzinfo=timezone.utc)
    services.allocator.allocate(
        "t1", "ord-1", [{"sku": "SKU-1", "quantity": 2}], "key-old", now_dt=t0
    )

    reconciler = RestockReconciler(store, services.inventory, services.idempotency)
    summary = reconciler.reconcile("t1", "key-old")
    assert summary["stock"] == {"SKU-1": 8}

    compactor = IdempotencyCompactor(store, services.inventory, services.idempotency)
    removed = compactor.compact(
        "t1", older_than_seconds=3600, now_dt=t0 + timedelta(hours=2)
    )
    assert removed == 1


def test_journal_archiver_prunes_old_entries(store):
    t0 = datetime(2026, 6, 1, 10, 0, tzinfo=timezone.utc)
    with store.transaction() as conn:
        journal.record(
            conn,
            {"message_id": "acme:ord-1", "claimed_by": "w1"},
            {"status": "ok"},
            now_dt=t0,
        )
        journal.record(
            conn,
            {"message_id": "acme:ord-2", "claimed_by": "w1"},
            {"status": "ok"},
            now_dt=t0 + timedelta(hours=3),
        )

    archiver = JournalArchiver(store)
    removed = archiver.prune_prefix(
        "acme", "ord-", older_than_seconds=3600, now_dt=t0 + timedelta(hours=3)
    )
    assert removed == 1
    remaining = [row["message_id"] for row in journal_rows(store)]
    assert remaining == ["acme:ord-2"]
