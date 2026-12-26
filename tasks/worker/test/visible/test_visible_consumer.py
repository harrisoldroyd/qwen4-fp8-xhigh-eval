"""The consumer processes a valid allocation message end to end."""

from worker import queue
from worker.consumer import Consumer
from test.support import build_services, enqueue_message, seed_inventory


def test_successful_message_is_processed_and_acked(store, config):
    seed_inventory(store, quantity=5)
    services = build_services(store, config)
    consumer = Consumer(
        store, config, inventory=services.inventory, allocator=services.allocator
    )
    payload = {
        "tenant_id": "t1",
        "order_id": "order-ok",
        "lines": [{"sku": "SKU-1", "quantity": 1}],
        "idempotency_key": "idem-ok",
    }
    enqueue_message(store, "msg-ok", payload=payload)

    outcome = consumer.process_one("worker-1")

    assert outcome is not None
    assert outcome.status == "processed"
    assert outcome.result["order_id"] == "order-ok"
    assert queue.get(store, "msg-ok")["status"] == "acked"
    assert services.inventory.get_stock("t1", "SKU-1") == 4
