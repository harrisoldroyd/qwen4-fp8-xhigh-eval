"""Queue basics: enqueue, claim, sequence ordering and acknowledge."""

from worker import clock, queue
from test.support import enqueue_message


def test_single_message_round_trip(store):
    enqueue_message(store, "msg-1", payload={"tenant_id": "t1"})
    assert queue.status_counts(store) == {"ready": 1}

    claimed = queue.claim(store, "worker-1", clock.now(), 60)
    assert claimed is not None
    assert claimed["message_id"] == "msg-1"
    assert claimed["status"] == "in_flight"
    assert claimed["attempts"] == 1

    with store.transaction() as conn:
        queue.ack(conn, "msg-1")
    assert queue.get(store, "msg-1")["status"] == "acked"


def test_claim_orders_messages_by_sequence_within_a_shard(store):
    now = clock.now()
    enqueue_message(
        store, "msg-seq-2", payload={"tenant_id": "t1"}, shard=2, sequence=2, now_dt=now
    )
    enqueue_message(
        store, "msg-seq-1", payload={"tenant_id": "t1"}, shard=2, sequence=1, now_dt=now
    )

    first = queue.claim(store, "worker-1", now, 60)
    second = queue.claim(store, "worker-1", now, 60)

    assert first is not None and first["message_id"] == "msg-seq-1"
    assert second is not None and second["message_id"] == "msg-seq-2"
