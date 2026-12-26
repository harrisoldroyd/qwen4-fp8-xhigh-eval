"""Outbound webhook delivery and transport reconnect telemetry."""

from datetime import datetime, timezone

from worker.connection import ConnectionMonitor
from worker.webhooks import WebhookDispatcher, WebhookResponse


def test_webhook_event_is_signed_and_delivered(store, config):
    captured = []

    def fake_transport(endpoint, headers, body):
        captured.append((endpoint, headers, body))
        return WebhookResponse(status_code=200, body="ok")

    now = datetime(2026, 6, 1, 12, 0, tzinfo=timezone.utc)
    dispatcher = WebhookDispatcher(store, config, transport=fake_transport)
    dispatcher.enqueue_event(
        tenant_id="t1",
        endpoint="https://hooks.example.test/orders",
        event_type="order.allocated",
        payload={"order_id": "ord-1"},
        now_dt=now,
    )

    summary = dispatcher.deliver_pending(now_dt=now)

    assert summary["delivered"] == 1
    assert len(captured) == 1
    assert captured[0][1]["X-Worker-Signature"].startswith("sha256=")
    assert dispatcher.status_counts() == {"delivered": 1}


def test_reconnect_emits_transport_and_subscription_telemetry():
    monitor = ConnectionMonitor()
    lines = monitor.reconnect()

    assert lines.count("connection established") == 2
    assert lines[-1] == "subscription restored"
