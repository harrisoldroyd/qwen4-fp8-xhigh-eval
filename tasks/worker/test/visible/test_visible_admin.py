"""Admin endpoints: public health probe and an authorised dead-letter read."""

from worker.admin import AdminApp


def test_health_and_authorised_dlq(store):
    app = AdminApp(store, token="tok")

    status, body = app.handle("GET", "/admin/health", {})
    assert status == 200
    assert body == {"status": "ok"}

    status, body = app.handle(
        "GET", "/admin/dlq", {"Authorization": "Bearer tok"}
    )
    assert status == 200
    assert body == {"dead_letters": []}
