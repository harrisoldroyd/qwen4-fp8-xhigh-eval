"""Inventory snapshot export and publishing."""

from datetime import datetime, timezone

from test.support import build_services, seed_inventory


def test_publish_snapshot_records_tenant_quantities(store, config, tmp_path):
    seed_inventory(store, tenant_id="t1", sku="SKU-1", quantity=12)
    seed_inventory(store, tenant_id="t1", sku="SKU-2", quantity=5)
    services = build_services(store, config)
    now = datetime(2026, 6, 1, 12, 0, tzinfo=timezone.utc)

    published = services.snapshots.publish_snapshot(
        "t1", "worker-1", staging_dir=tmp_path / "staging", now_dt=now
    )

    assert published["item_count"] == 2
    assert published["total_units"] == 17
    latest = services.snapshots.latest("t1")
    assert latest is not None
    assert latest["items"] == {"SKU-1": 12, "SKU-2": 5}
