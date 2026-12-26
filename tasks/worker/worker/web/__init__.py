"""Embedded operations web UI, API endpoints, auth and WSGI integration."""

from .assets import DASHBOARD_CSS, static_asset_response, status_badge_svg
from .auth import AuthContext, TokenAuthenticator
from .dashboard import DashboardApp, DashboardHandler, DashboardResponse, serve_dashboard
from .html_views import (
    render_dashboard_page,
    render_metrics_cards,
    render_staleness_table,
    render_topology_table,
)
from .serialization import (
    canonical_query_string,
    compute_etag,
    encode_json_bytes,
    etag_matches,
    negotiate_metrics_format,
    parse_positive_int,
    parse_query_params,
)
from .topology import TopologySnapshotBuilder
from .wsgi import build_wsgi_app

__all__ = [
    "AuthContext",
    "DASHBOARD_CSS",
    "DashboardApp",
    "DashboardHandler",
    "DashboardResponse",
    "TokenAuthenticator",
    "TopologySnapshotBuilder",
    "build_wsgi_app",
    "canonical_query_string",
    "compute_etag",
    "encode_json_bytes",
    "etag_matches",
    "negotiate_metrics_format",
    "parse_positive_int",
    "parse_query_params",
    "render_dashboard_page",
    "render_metrics_cards",
    "render_staleness_table",
    "render_topology_table",
    "serve_dashboard",
    "static_asset_response",
    "status_badge_svg",
]
