import json
from datetime import datetime, timezone

from worker.__main__ import main as cli_main
from worker.admin import AdminApp
from worker.collectors.staleness import StalenessTracker
from worker.inventory import InventoryService
from worker.web import DashboardApp, build_wsgi_app


def test_dashboard_html_static_and_authenticated_api(store):
    t0 = datetime(2026, 6, 1, 16, 0, 0, tzinfo=timezone.utc)
    InventoryService(store).set_stock("acme", "SKU-W", 25, version=1)
    StalenessTracker(store).record_poll_success("acme", "http-1", items_received=1, now_dt=t0)

    app = DashboardApp(store, token="admin-secret", tenant_tokens={"acme": "acme-key"})
    html_resp = app.handle("GET", "/", headers={"Authorization": "Bearer admin-secret"}, now_dt=t0)
    assert html_resp.status_code == 200
    assert "text/html" in html_resp.content_type
    assert b"Fulfilment Worker Operations" in html_resp.body

    css_resp = app.handle("GET", "/static/dashboard.css", now_dt=t0)
    assert css_resp.status_code == 200
    assert "ETag" in css_resp.headers
    not_mod = app.handle(
        "GET",
        "/static/dashboard.css",
        headers={"If-None-Match": css_resp.headers["ETag"]},
        now_dt=t0,
    )
    assert not_mod.status_code == 304

    unauth = app.handle("GET", "/api/topology", now_dt=t0)
    assert unauth.status_code == 401

    forbidden = app.handle(
        "GET",
        "/api/reports?tenant=other",
        headers={"Authorization": "Bearer acme-key"},
        now_dt=t0,
    )
    assert forbidden.status_code == 403

    admin_hdr = {"Authorization": "Bearer admin-secret"}
    topo = app.handle("GET", "/api/topology", headers=admin_hdr, now_dt=t0)
    assert topo.status_code == 200
    topo_data = json.loads(topo.body)
    assert any(t["tenant_id"] == "acme" for t in topo_data["tenants"])

    stale = app.handle("GET", "/api/staleness?tenant=acme", headers=admin_hdr, now_dt=t0)
    assert stale.status_code == 200
    assert json.loads(stale.body)["summary"]["fresh"] == 1

    prom = app.handle(
        "GET", "/api/metrics?format=prometheus", headers=admin_hdr, now_dt=t0
    )
    assert prom.status_code == 200
    assert b"worker_queue_messages" in prom.body

    rep = app.handle(
        "GET",
        "/api/reports?tenant=acme",
        headers={"Authorization": "Bearer acme-key"},
        now_dt=t0,
    )
    assert rep.status_code == 200
    assert json.loads(rep.body)["digest"]["total_on_hand"] == 25


def test_wsgi_adapter_and_cli_reporting_commands(store, tmp_path, capsys):
    InventoryService(store).set_stock("acme", "SKU-CLI", 12, version=1)
    admin = AdminApp(store, token="admin-secret")
    wsgi = build_wsgi_app(admin.dashboard, admin_app=admin)

    captured: dict = {}

    def start_response(status, headers):
        captured["status"] = status
        captured["headers"] = dict(headers)

    body_chunks = wsgi(
        {
            "REQUEST_METHOD": "GET",
            "PATH_INFO": "/admin/topology",
            "QUERY_STRING": "",
            "HTTP_AUTHORIZATION": "Bearer admin-secret",
        },
        start_response,
    )
    assert captured["status"].startswith("200")
    assert json.loads(b"".join(body_chunks))["shard_count"] == 4

    db_path = str(store.path)
    assert cli_main(["--db", db_path, "audit", "--tenant", "acme"]) == 0
    assert json.loads(capsys.readouterr().out)["status"] == "balanced"

    assert cli_main(["--db", db_path, "prometheus"]) == 0
    assert "worker_queue_messages" in capsys.readouterr().out

    assert cli_main(["--db", db_path, "report", "--tenant", "acme", "--format", "table"]) == 0
    assert "SKU" in capsys.readouterr().out

    assert cli_main(["--db", db_path, "health", "--tenant", "acme"]) == 0
    assert json.loads(capsys.readouterr().out)["tenant_id"] == "acme"

    drop_dir = tmp_path / "cli_drop"
    drop_dir.mkdir()
    (drop_dir / "feed.csv").write_text("sku,quantity,version\nSKU-DROP,7,1\n", encoding="utf-8")
    assert (
        cli_main(
            [
                "--db",
                db_path,
                "collect-drop",
                "--tenant",
                "acme",
                "--drop-dir",
                str(drop_dir),
            ]
        )
        == 0
    )
    assert json.loads(capsys.readouterr().out)["items_ingested"] == 1
