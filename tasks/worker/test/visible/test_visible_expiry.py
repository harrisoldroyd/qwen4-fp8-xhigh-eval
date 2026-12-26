"""The expiry sweep releases stale reservations."""

from datetime import timedelta

from worker import clock
from worker.expiry import ExpirySweeper
from test.support import build_services, seed_inventory


def test_sweep_releases_stale_reservations(store, config):
    seed_inventory(store, quantity=10)
    services = build_services(store, config)
    services.allocator.allocate(
        "t1", "old-1", [{"sku": "SKU-1", "quantity": 2}], "idem-old-1"
    )
    services.allocator.allocate(
        "t1", "old-2", [{"sku": "SKU-1", "quantity": 2}], "idem-old-2"
    )
    old_timestamp = clock.timestamp(clock.now() - timedelta(hours=2))
    with store.transaction() as conn:
        conn.execute("UPDATE allocations SET created_at = ?", (old_timestamp,))

    result = ExpirySweeper(store, services.inventory, config).sweep("t1")

    assert result["expired"] >= 1
    assert services.inventory.get_stock("t1", "SKU-1") >= 8
