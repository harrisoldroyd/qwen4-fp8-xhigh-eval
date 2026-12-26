"""Embedded stdlib HTTP operations dashboard and JSON/Prometheus API."""

from __future__ import annotations

from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from .. import clock
from ..collectors.metrics_collector import MetricsCollector
from ..collectors.staleness import StalenessTracker
from ..config import WorkerConfig
from ..reporting.audit_report import AuditReportBuilder
from ..reporting.digest import DigestBuilder
from ..reporting.prometheus import PrometheusFormatter
from .assets import static_asset_response
from .auth import TokenAuthenticator
from .html_views import render_dashboard_page
from .serialization import (
    compute_etag,
    encode_json_bytes,
    etag_matches,
    negotiate_metrics_format,
    parse_positive_int,
    parse_query_params,
)
from .topology import TopologySnapshotBuilder


@dataclass(frozen=True)
class DashboardResponse:
    status_code: int
    content_type: str
    body: bytes
    headers: dict[str, str] = field(default_factory=dict)


@dataclass(frozen=True)
class _CachedResponse:
    expires_at: float
    content_type: str
    body: bytes
    etag: str


class DashboardApp:
    """Serves the operations HTML UI and ``/api/*`` telemetry & reporting endpoints."""

    def __init__(
        self,
        store,
        *,
        token: str | None = None,
        tenant_tokens: dict[str, str] | None = None,
        config: WorkerConfig | None = None,
        metrics: MetricsCollector | None = None,
    ):
        self.store = store
        self.config = config or WorkerConfig()
        self.auth = TokenAuthenticator(
            admin_token=token or self.config.admin_token,
            tenant_tokens=tenant_tokens,
        )
        self.metrics = metrics or MetricsCollector(self.config)
        self.staleness = StalenessTracker(store, self.config)
        self.topology = TopologySnapshotBuilder(store, config=self.config)
        self.digests = DigestBuilder(store, self.config)
        self.audits = AuditReportBuilder(store)
        self.prometheus = PrometheusFormatter(
            store, config=self.config, metrics=self.metrics
        )
        self._cache: dict[str, _CachedResponse] = {}

    def register_tenant_token(self, tenant_id: str, token: str) -> None:
        """Register a tenant-scoped bearer token for API access."""

        self.auth.register_tenant_token(tenant_id, token)

    def invalidate_cache(self) -> None:
        """Clear all cached API responses."""

        self._cache.clear()

    def handle(
        self,
        method: str,
        raw_path: str,
        headers: dict[str, str] | None = None,
        *,
        now_dt=None,
    ) -> DashboardResponse:
        """Process one HTTP request and return a ``DashboardResponse``."""

        moment = now_dt or clock.now()
        norm_headers = {
            str(k).lower(): str(v) for k, v in (headers or {}).items()
        }
        route, params = parse_query_params(raw_path)

        if method != "GET":
            return self._json_response(405, {"error": "method not allowed"})

        asset = static_asset_response(route)
        if asset is not None:
            status, ctype, body, etag = asset
            if etag_matches(norm_headers.get("if-none-match"), etag):
                return DashboardResponse(304, ctype, b"", {"ETag": etag})
            return DashboardResponse(
                status,
                ctype,
                body,
                {"ETag": etag, "Cache-Control": "public, max-age=300"},
            )

        if route in {"/", "/dashboard"}:
            auth_ctx = self.auth.authenticate(norm_headers)
            if not auth_ctx.authenticated:
                return self._json_response(401, {"error": "unauthorized"})
            return self._render_html(moment)

        if not route.startswith("/api/"):
            return self._json_response(404, {"error": "not found"})

        auth_ctx = self.auth.authenticate(norm_headers)
        if not auth_ctx.authenticated:
            return self._json_response(401, {"error": "unauthorized"})

        requested_tenant = params.get("tenant") or norm_headers.get("x-tenant-id")
        effective_tenant, allowed = self.auth.resolve_tenant(
            auth_ctx, requested_tenant
        )
        if not allowed:
            return self._json_response(403, {"error": "forbidden for tenant"})

        if route not in {
            "/api/topology",
            "/api/staleness",
            "/api/metrics",
            "/api/reports",
        }:
            return self._json_response(404, {"error": "not found"})

        cache_key = (route, effective_tenant or "", tuple(sorted(params.items())))
        now_ts = moment.timestamp()
        cached = self._cache.get(cache_key)
        if cached is not None and cached.expires_at > now_ts:
            if etag_matches(norm_headers.get("if-none-match"), cached.etag):
                return DashboardResponse(
                    304,
                    cached.content_type,
                    b"",
                    {"ETag": cached.etag},
                )
            return DashboardResponse(
                200,
                cached.content_type,
                cached.body,
                {
                    "ETag": cached.etag,
                    "Cache-Control": f"private, max-age={self.config.dashboard_cache_ttl_seconds}",
                },
            )

        content_type, body = self._compute_api_payload(
            route,
            params,
            norm_headers,
            effective_tenant,
            moment,
        )
        etag = compute_etag(body)
        ttl = max(0, int(self.config.dashboard_cache_ttl_seconds))
        if ttl > 0:
            self._cache[cache_key] = _CachedResponse(
                expires_at=now_ts + ttl,
                content_type=content_type,
                body=body,
                etag=etag,
            )
        if etag_matches(norm_headers.get("if-none-match"), etag):
            return DashboardResponse(304, content_type, b"", {"ETag": etag})
        return DashboardResponse(
            200,
            content_type,
            body,
            {
                "ETag": etag,
                "Cache-Control": f"private, max-age={ttl}",
            },
        )

    def _compute_api_payload(
        self,
        route: str,
        params: dict[str, str],
        headers: dict[str, str],
        tenant_id: str | None,
        moment,
    ) -> tuple[str, bytes]:
        if route == "/api/topology":
            data = self.topology.build(tenant_id=tenant_id, now_dt=moment)
            return "application/json", encode_json_bytes(data)

        if route == "/api/staleness":
            statuses = self.staleness.list_status(
                tenant_id=tenant_id, now_dt=moment
            )
            data = {
                "tenant_id": tenant_id,
                "generated_at": clock.timestamp(moment),
                "summary": self.staleness.summary_counts(
                    tenant_id=tenant_id, now_dt=moment
                ),
                "feeds": [
                    {
                        "tenant_id": item.tenant_id,
                        "source_id": item.source_id,
                        "last_poll_at": item.last_poll_at,
                        "last_item_at": item.last_item_at,
                        "age_seconds": item.age_seconds,
                        "consecutive_errors": item.consecutive_errors,
                        "last_error": item.last_error,
                        "status": item.status,
                    }
                    for item in statuses
                ],
            }
            return "application/json", encode_json_bytes(data)

        if route == "/api/metrics":
            fmt = negotiate_metrics_format(params, headers)
            if fmt == "prometheus":
                text = self.prometheus.render(now_dt=moment)
                return (
                    "text/plain; version=0.0.4; charset=utf-8",
                    text.encode("utf-8"),
                )
            window = parse_positive_int(
                params,
                "window",
                self.config.metrics_window_seconds,
                maximum=86400,
            )
            data = {
                "tenant_id": tenant_id,
                "window_seconds": window,
                "snapshot": self.metrics.snapshot_all(
                    tenant_id=tenant_id,
                    window_seconds=window,
                    now_dt=moment,
                ),
            }
            return "application/json", encode_json_bytes(data)

        # /api/reports
        digest = self.digests.build(tenant_id=tenant_id, now_dt=moment)
        audit_payload = None
        if tenant_id is not None:
            report = self.audits.build_tenant_report(tenant_id, now_dt=moment)
            audit_payload = self.audits.to_dict(report)
        data = {
            "tenant_id": tenant_id,
            "generated_at": digest.generated_at,
            "digest": {
                "inventory_skus": digest.inventory_skus,
                "total_on_hand": digest.total_on_hand,
                "fill_rate_pct": digest.fill_rate_pct,
                "open_backorders": digest.open_backorders,
                "open_alerts": digest.open_alerts,
                "queue_counts": digest.queue_counts,
                "webhook_counts": digest.webhook_counts,
            },
            "audit": audit_payload,
        }
        return "application/json", encode_json_bytes(data)

    def _render_html(self, moment) -> DashboardResponse:
        digest = self.digests.build(tenant_id=None, now_dt=moment)
        topo = self.topology.build(tenant_id=None, now_dt=moment)
        feeds = [
            {
                "tenant_id": item.tenant_id,
                "source_id": item.source_id,
                "status": item.status,
                "age_seconds": item.age_seconds,
                "consecutive_errors": item.consecutive_errors,
            }
            for item in self.staleness.list_status(now_dt=moment)
        ]
        stale_counts = digest.staleness_counts
        if stale_counts.get("stale", 0) > 0:
            overall = "stale"
        elif stale_counts.get("degraded", 0) > 0 or digest.open_alerts > 0:
            overall = "degraded"
        else:
            overall = "ok"
        cards = [
            ("SKUs Tracked", str(digest.inventory_skus)),
            ("Total On Hand", str(digest.total_on_hand)),
            ("Fill Rate", f"{digest.fill_rate_pct:.1f}%"),
            ("Open Backorders", str(digest.open_backorders)),
            ("Open Alerts", str(digest.open_alerts)),
        ]
        html_doc = render_dashboard_page(
            title="Fulfilment Worker Operations",
            generated_at=digest.generated_at,
            overall_status=overall,
            summary_cards=cards,
            feeds=feeds,
            topology=topo,
        )
        body = html_doc.encode("utf-8")
        return DashboardResponse(
            200,
            "text/html; charset=utf-8",
            body,
            {"Cache-Control": "no-store"},
        )

    def _json_response(self, status_code: int, payload: dict) -> DashboardResponse:
        return DashboardResponse(
            status_code,
            "application/json",
            encode_json_bytes(payload),
        )


class DashboardHandler(BaseHTTPRequestHandler):
    app: DashboardApp

    def do_GET(self) -> None:  # noqa: N802 - BaseHTTPRequestHandler API
        resp = self.app.handle("GET", self.path, dict(self.headers.items()))
        self.send_response(resp.status_code)
        self.send_header("Content-Type", resp.content_type)
        for key, value in resp.headers.items():
            self.send_header(key, value)
        self.send_header("Content-Length", str(len(resp.body)))
        self.end_headers()
        if resp.body:
            self.wfile.write(resp.body)

    def log_message(self, format: str, *args) -> None:  # noqa: A002
        return


def serve_dashboard(
    app: DashboardApp, host: str = "127.0.0.1", port: int = 8081
) -> ThreadingHTTPServer:
    """Create a stdlib ``ThreadingHTTPServer`` serving ``DashboardApp`` (not started)."""

    handler = type("BoundDashboardHandler", (DashboardHandler,), {"app": app})
    return ThreadingHTTPServer((host, port), handler)
