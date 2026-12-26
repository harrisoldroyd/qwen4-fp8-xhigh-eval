"""Escaped HTML5 server-side templates for the embedded operations dashboard."""

from __future__ import annotations

import html

from .assets import status_badge_svg


def render_metrics_cards(summary_cards: list[tuple[str, str]]) -> str:
    """Render metric summary cards with escaped labels and values."""

    parts = ['<section class="grid">']
    for title, value in summary_cards:
        parts.append(
            '<div class="card">'
            f"<h3>{html.escape(str(title))}</h3>"
            f'<div class="metric">{html.escape(str(value))}</div>'
            "</div>"
        )
    parts.append("</section>")
    return "\n".join(parts)


def render_staleness_table(feeds: list[dict]) -> str:
    """Render an HTML table of collector feed staleness entries."""

    rows: list[str] = []
    for entry in feeds:
        status = str(entry.get("status", "missing"))
        css_class = f"badge-{html.escape(status)}"
        rows.append(
            "<tr>"
            f"<td>{html.escape(str(entry.get('tenant_id', '')))}</td>"
            f"<td>{html.escape(str(entry.get('source_id', '')))}</td>"
            f'<td class="{css_class}">{html.escape(status)}</td>'
            f"<td>{html.escape(str(entry.get('age_seconds', 0)))}s</td>"
            f"<td>{html.escape(str(entry.get('consecutive_errors', 0)))}</td>"
            "</tr>"
        )
    if not rows:
        rows.append('<tr><td colspan="5">No collector sources recorded.</td></tr>')
    return (
        "<h2>Feed Freshness</h2>"
        "<table><thead><tr>"
        "<th>Tenant</th><th>Source</th><th>Status</th><th>Age</th><th>Errors</th>"
        "</tr></thead><tbody>"
        + "".join(rows)
        + "</tbody></table>"
    )


def render_topology_table(topology: dict) -> str:
    """Render an HTML table of tenants, shards and warehouse zones."""

    tenant_rows = [
        "<tr>"
        f"<td>{html.escape(str(item['tenant_id']))}</td>"
        f"<td>{html.escape(str(item['shard']))}</td>"
        "</tr>"
        for item in topology.get("tenants", [])
    ]
    if not tenant_rows:
        tenant_rows.append('<tr><td colspan="2">No active tenants.</td></tr>')

    wh_rows = [
        "<tr>"
        f"<td>{html.escape(str(wh['zone']))}</td>"
        f"<td>{html.escape(str(wh['region']))}</td>"
        f"<td>{'yes' if wh['supports_hazmat'] else 'no'}</td>"
        f"<td>{'yes' if wh['supports_cold_chain'] else 'no'}</td>"
        "</tr>"
        for wh in topology.get("warehouses", [])
    ]
    return (
        "<h2>Tenant Shard Topology</h2>"
        "<table><thead><tr><th>Tenant</th><th>Shard</th></tr></thead><tbody>"
        + "".join(tenant_rows)
        + "</tbody></table>"
        "<h2>Warehouse Zones</h2>"
        "<table><thead><tr>"
        "<th>Zone</th><th>Region</th><th>Hazmat</th><th>Cold Chain</th>"
        "</tr></thead><tbody>"
        + "".join(wh_rows)
        + "</tbody></table>"
    )


def render_dashboard_page(
    *,
    title: str,
    generated_at: str,
    overall_status: str,
    summary_cards: list[tuple[str, str]],
    feeds: list[dict],
    topology: dict,
) -> str:
    """Compose the full escaped HTML5 dashboard document."""

    badge = status_badge_svg("cluster", overall_status)
    return (
        "<!DOCTYPE html>\n"
        '<html lang="en">\n'
        "<head>\n"
        '  <meta charset="utf-8">\n'
        f"  <title>{html.escape(title)}</title>\n"
        '  <link rel="stylesheet" href="/static/dashboard.css">\n'
        "</head>\n"
        "<body>\n"
        "  <header>\n"
        f"    <div><strong>{html.escape(title)}</strong> "
        f"<small>({html.escape(generated_at)})</small></div>\n"
        f"    <div>{badge}</div>\n"
        "  </header>\n"
        "  <main>\n"
        f"    {render_metrics_cards(summary_cards)}\n"
        f"    {render_staleness_table(feeds)}\n"
        f"    {render_topology_table(topology)}\n"
        "  </main>\n"
        "</body>\n"
        "</html>\n"
    )
