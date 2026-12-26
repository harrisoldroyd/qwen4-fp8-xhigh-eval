"""Embedded static CSS and SVG badge assets for the ops dashboard."""

from __future__ import annotations

import html

from .serialization import compute_etag

DASHBOARD_CSS = """\
:root {
  --bg: #0f172a;
  --panel: #1e293b;
  --border: #334155;
  --text: #e2e8f0;
  --muted: #94a3b8;
  --ok: #22c55e;
  --warn: #f59e0b;
  --crit: #ef4444;
}
* { box-sizing: border-box; }
body {
  margin: 0;
  font-family: ui-sans-serif, system-ui, -apple-system, sans-serif;
  background: var(--bg);
  color: var(--text);
  line-height: 1.5;
}
header {
  padding: 1rem 2rem;
  border-bottom: 1px solid var(--border);
  display: flex;
  justify-content: space-between;
  align-items: center;
}
main {
  max-width: 1120px;
  margin: 1.5rem auto;
  padding: 0 1.5rem 2rem;
}
.grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 1rem;
  margin-bottom: 1.5rem;
}
.card {
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 1rem;
}
.card h3 {
  margin: 0 0 0.25rem;
  font-size: 0.85rem;
  color: var(--muted);
  text-transform: uppercase;
}
.metric {
  font-size: 1.65rem;
  font-weight: 700;
}
table {
  width: 100%;
  border-collapse: collapse;
  background: var(--panel);
  border: 1px solid var(--border);
  margin-bottom: 1.5rem;
}
th, td {
  padding: 0.6rem 0.75rem;
  border-bottom: 1px solid var(--border);
  text-align: left;
  font-size: 0.9rem;
}
.badge-fresh { color: var(--ok); font-weight: 600; }
.badge-degraded { color: var(--warn); font-weight: 600; }
.badge-stale { color: var(--crit); font-weight: 600; }
"""

STATUS_COLORS: dict[str, str] = {
    "fresh": "#22c55e",
    "balanced": "#22c55e",
    "ok": "#22c55e",
    "degraded": "#f59e0b",
    "warning": "#f59e0b",
    "stale": "#ef4444",
    "critical": "#ef4444",
    "discrepancy": "#ef4444",
}


def status_badge_svg(label: str, status: str) -> str:
    """Generate a compact inline SVG badge for a status indicator."""

    clean_label = html.escape(label.strip() or "status")
    clean_status = html.escape(status.strip() or "unknown")
    color = STATUS_COLORS.get(status.strip().lower(), "#64748b")
    return (
        '<svg xmlns="http://www.w3.org/2000/svg" width="140" height="20" role="img">'
        f'<rect width="70" height="20" fill="#1e293b"/>'
        f'<rect x="70" width="70" height="20" fill="{color}"/>'
        f'<text x="35" y="14" fill="#e2e8f0" font-size="11" text-anchor="middle">'
        f"{clean_label}</text>"
        f'<text x="105" y="14" fill="#0f172a" font-size="11" text-anchor="middle">'
        f"{clean_status}</text>"
        "</svg>"
    )


def static_asset_response(asset_path: str) -> tuple[int, str, bytes, str] | None:
    """Return ``(status, content_type, body, etag)`` for an embedded static asset."""

    if asset_path == "/static/dashboard.css":
        body = DASHBOARD_CSS.encode("utf-8")
        return 200, "text/css; charset=utf-8", body, compute_etag(body)
    return None
