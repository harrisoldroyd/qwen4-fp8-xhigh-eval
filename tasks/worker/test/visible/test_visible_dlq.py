"""Dead letters can be redriven explicitly by the dead-letter service."""

from datetime import timedelta

from worker import clock, queue
from worker.deadletter import DeadLetterQueue
from test.support import enqueue_message, pending_dead_letters


def test_mature_dead_letter_is_redriven(store):
    enqueue_message(store, "msg-dead", payload={"tenant_id": "t1"})
    dlq = DeadLetterQueue(store)
    dlq.add(
        message_id="msg-dead",
        tenant_id="t1",
        payload="{}",
        error="simulated failure",
        attempts=2,
        now_dt=clock.now() - timedelta(hours=2),
    )
    assert pending_dead_letters(store) == 1

    redriven = dlq.drain(clock.now(), retention_seconds=3600)

    assert redriven == 1
    assert pending_dead_letters(store) == 0
    assert queue.get(store, "msg-dead")["status"] == "ready"
