"""Supplier feed parsing and inventory updates."""

from worker.feed import load_feed
from test.support import build_services, write_feed


def test_newer_feed_revision_updates_stock(store, tmp_path):
    services = build_services(store)
    feed_path = write_feed(tmp_path / "feed.csv", [("SKU-1", 12, 2), ("SKU-2", 4, 1)])

    result = services.inventory.sync_from_feed("t1", feed_path)

    assert result["rows"] == 2
    assert services.inventory.get_stock("t1", "SKU-1") == 12
    assert services.inventory.get_stock("t1", "SKU-2") == 4
    with store.read() as conn:
        versions = {
            row["sku"]: row["version"]
            for row in conn.execute("SELECT sku, version FROM inventory").fetchall()
        }
    assert versions == {"SKU-1": 2, "SKU-2": 1}


def test_feed_allows_zero_quantity_and_extra_columns(tmp_path):
    feed_path = tmp_path / "extended.csv"
    feed_path.write_text(
        "sku,quantity,version,warehouse,supplier_note\n"
        "SKU-OUT,0,3,eu-west-1,backordered\n"
        "SKU-IN,15,2,eu-west-1,ok\n",
        encoding="utf-8",
    )

    rows = load_feed(feed_path)

    assert len(rows) == 2
    assert (rows[0].sku, rows[0].quantity, rows[0].version) == ("SKU-OUT", 0, 3)
    assert (rows[1].sku, rows[1].quantity, rows[1].version) == ("SKU-IN", 15, 2)
