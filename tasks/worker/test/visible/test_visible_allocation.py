"""Happy-path allocation and repeated-call behaviour."""

from test.support import build_services, count_allocations, seed_inventory


def test_allocation_reserves_stock_and_records_line(store):
    seed_inventory(store, quantity=10)
    services = build_services(store)

    result = services.allocator.allocate(
        "t1", "order-1", [{"sku": "SKU-1", "quantity": 3}], "idem-1"
    )

    assert result["status"] == "allocated"
    assert result["order_id"] == "order-1"
    assert result["allocations"] == [
        {"allocation_id": 1, "sku": "SKU-1", "quantity": 3}
    ]
    assert services.inventory.get_stock("t1", "SKU-1") == 7
    assert count_allocations(store, order_id="order-1") == 1


def test_repeating_a_request_returns_the_same_result(store):
    seed_inventory(store, quantity=10)
    services = build_services(store)

    first = services.allocator.allocate(
        "t1", "order-2", [{"sku": "SKU-1", "quantity": 2}], "idem-2"
    )
    second = services.allocator.allocate(
        "t1", "order-2", [{"sku": "SKU-1", "quantity": 2}], "idem-2"
    )

    assert second == first
