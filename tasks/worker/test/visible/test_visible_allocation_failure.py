"""An order that fails on its first line leaves nothing behind."""

import pytest

from test.support import build_services, count_allocations, seed_inventory
from worker.errors import InsufficientStock


def test_first_line_failure_leaves_no_allocation(store):
    seed_inventory(store, quantity=1)
    services = build_services(store)

    with pytest.raises(InsufficientStock):
        services.allocator.allocate(
            "t1", "order-3", [{"sku": "SKU-1", "quantity": 5}], "idem-3"
        )

    assert services.inventory.get_stock("t1", "SKU-1") == 1
    assert count_allocations(store) == 0
