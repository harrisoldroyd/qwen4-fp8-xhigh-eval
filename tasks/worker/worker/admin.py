"""Read-only administrative HTTP endpoints."""

from __future__ import annotations

import hmac
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from . import journal, queue
from .config import WorkerConfig
from .inventory import InventoryService
from .lease import LeaseRegistry
from .snapshots import SnapshotService
from .web.dashboard import DashboardApp
from .web.wsgi import build_wsgi_app
from .webhooks import WebhookDispatcher


class AdminApp:
    def __init__(
        self,
        store,
        token: str | None = None,
        config: WorkerConfig | None = None,
    ):
        self.store = store
        self.config = config or WorkerConfig()
        self.token = token or self.config.admin_token
        self.leases = LeaseRegistry(store)
        self.snapshots = SnapshotService(
            store, InventoryService(store, self.config), self.leases, self.config
        )
        self.webhooks = WebhookDispatcher(store, self.config)
        self.dashboard = DashboardApp(
            store, token=self.token, config=self.config
        )

    def handle(self, method: str, path: str, headers=None):
        """Return ``(status_code, json_body)`` for one HTTP request."""

        headers = {
            str(key).lower(): str(value) for key, value in (headers or {}).items()
        }
        path = path.split("?", 1)[0]
        if method != "GET":
            return 405, {"error": "method not allowed"}
        public_paths = frozenset({"/admin/health"})
        if path not in public_paths and not self._authorized(headers):
            return 401, {"error": "unauthorized"}
        if path == "/admin/health":
            return 200, {"status": "ok"}
        if path == "/admin/metrics":
            return 200, self._metrics()
        if path == "/admin/dlq":
            return 200, self._dlq()
        if path == "/admin/leases":
            return 200, {"leases": self.leases.list_active()}
        if path == "/admin/snapshots":
            return 200, {"snapshots": self.snapshots.list_all()}
        if path == "/admin/topology":
            return 200, self.dashboard.topology.build()
        if path == "/admin/staleness":
            return 200, {
                "summary": self.dashboard.staleness.summary_counts(),
                "feeds": [
                    {
                        "tenant_id": item.tenant_id,
                        "source_id": item.source_id,
                        "status": item.status,
                        "age_seconds": item.age_seconds,
                    }
                    for item in self.dashboard.staleness.list_status()
                ],
            }
        return 404, {"error": "not found"}

    def to_wsgi(self):
        """Return a PEP 3333 WSGI callable combining admin and dashboard routes."""

        return build_wsgi_app(self.dashboard, admin_app=self)

    def _authorized(self, headers) -> bool:
        supplied = headers.get("authorization", "")
        scheme, _, token = supplied.partition(" ")
        if scheme.lower() != "bearer":
            return False
        return hmac.compare_digest(token.strip(), self.token)

    def _metrics(self) -> dict:
        return {
            "messages": queue.status_counts(self.store),
            "journal_entries": journal.count(self.store),
            "webhooks": self.webhooks.status_counts(),
            "shard_count": self.config.shard_count,
        }

    def _dlq(self) -> dict:
        with self.store.read() as conn:
            rows = conn.execute(
                "SELECT id, message_id, tenant_id, error, attempts, "
                "redrive_count, created_at, redriven "
                "FROM dead_letters ORDER BY id"
            ).fetchall()
        return {"dead_letters": [dict(row) for row in rows]}


class AdminHandler(BaseHTTPRequestHandler):
    app: AdminApp

    def do_GET(self) -> None:  # noqa: N802 - BaseHTTPRequestHandler API
        status, body = self.app.handle("GET", self.path, self.headers)
        payload = json.dumps(body).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def log_message(self, format: str, *args) -> None:  # noqa: A002
        return


def serve(app: AdminApp, host: str = "127.0.0.1", port: int = 8080):
    """Create an HTTP server for ``app`` (not started)."""

    handler = type("BoundAdminHandler", (AdminHandler,), {"app": app})
    return ThreadingHTTPServer((host, port), handler)
