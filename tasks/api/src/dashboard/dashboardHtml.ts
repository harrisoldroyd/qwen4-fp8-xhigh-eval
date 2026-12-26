import type { Order } from "../types.ts";
import type { AuditEntry } from "../collectors/auditLog.ts";
import type { MetricsSnapshot } from "../collectors/metricsCollector.ts";
import type { InventorySnapshot } from "../collectors/snapshotCollector.ts";
import type { AnalyticsReport } from "../processors/analyticsProcessor.ts";
import type { WebhookSummary } from "../processors/webhookProcessor.ts";
import type { DiagnosticsReport } from "./healthDiagnostics.ts";

export interface DashboardRenderInput {
  metrics: MetricsSnapshot;
  analytics: AnalyticsReport;
  inventorySnapshot: InventorySnapshot;
  diagnostics: DiagnosticsReport;
  webhooks: WebhookSummary;
  recentOrders: Order[];
  recentAudit: AuditEntry[];
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function formatMoney(amount: number): string {
  return `$${amount.toFixed(2)}`;
}

function formatPercent(ratio: number): string {
  return `${(ratio * 100).toFixed(1)}%`;
}

function statusBadge(status: string): string {
  const normalized = status.toLowerCase();
  let tone = "neutral";
  if (
    normalized === "healthy" ||
    normalized === "pass" ||
    normalized === "fulfilled" ||
    normalized === "delivered"
  ) {
    tone = "ok";
  } else if (
    normalized === "degraded" ||
    normalized === "warn" ||
    normalized === "partially_refunded" ||
    normalized === "retrying" ||
    normalized === "low"
  ) {
    tone = "warn";
  } else if (
    normalized === "unhealthy" ||
    normalized === "fail" ||
    normalized === "cancelled" ||
    normalized === "dead_letter" ||
    normalized === "out_of_stock" ||
    normalized === "critical"
  ) {
    tone = "err";
  }
  return `<span class="badge badge-${tone}">${escapeHtml(status)}</span>`;
}

function renderRevenueSparkline(analytics: AnalyticsReport): string {
  const points = analytics.timeSeries.slice(-12);
  if (points.length === 0) {
    return `<div class="empty">No order time-series points recorded yet.</div>`;
  }

  const width = 420;
  const height = 110;
  const padding = 14;
  const maxVal = Math.max(1, ...points.map((point) => point.gmv));
  const barGap = 6;
  const usableWidth = width - padding * 2;
  const barWidth = Math.max(
    8,
    Math.floor((usableWidth - barGap * (points.length - 1)) / points.length),
  );

  const bars = points
    .map((point, index) => {
      const barHeight = Math.max(3, Math.round((point.gmv / maxVal) * (height - padding * 2 - 14)));
      const x = padding + index * (barWidth + barGap);
      const y = height - padding - barHeight;
      const title = `${point.bucket}: ${formatMoney(point.gmv)} (${point.orders} orders)`;
      return `<rect x="${x}" y="${y}" width="${barWidth}" height="${barHeight}" rx="3" fill="#2563eb"><title>${escapeHtml(title)}</title></rect>`;
    })
    .join("");

  return `<svg class="sparkline" viewBox="0 0 ${width} ${height}" role="img" aria-label="Revenue by time bucket">${bars}</svg>`;
}

function renderCategoryTable(analytics: AnalyticsReport): string {
  if (analytics.byCategory.length === 0) {
    return `<div class="empty">No category sales recorded yet.</div>`;
  }

  const rows = analytics.byCategory
    .map(
      (cat) => `<tr>
        <td>${escapeHtml(cat.categoryName)}</td>
        <td class="num">${cat.unitsSold}</td>
        <td class="num">${formatMoney(cat.grossSales)}</td>
        <td class="num">${formatPercent(cat.shareOfGmv)}</td>
      </tr>`,
    )
    .join("");

  return `<table>
    <thead><tr><th>Category</th><th class="num">Units</th><th class="num">Gross Sales</th><th class="num">GMV Share</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>`;
}

function renderLowStockTable(snapshot: InventorySnapshot): string {
  if (snapshot.lowStockAlerts.length === 0) {
    return `<div class="empty">All SKUs are above low-stock thresholds.</div>`;
  }

  const rows = snapshot.lowStockAlerts
    .slice(0, 10)
    .map(
      (alert) => `<tr>
        <td>${escapeHtml(alert.name)}</td>
        <td><code>${escapeHtml(alert.slug)}</code></td>
        <td class="num">${alert.stockOnHand}</td>
        <td class="num">${alert.reserved}</td>
        <td class="num">${alert.available}</td>
        <td>${statusBadge(alert.severity)}</td>
      </tr>`,
    )
    .join("");

  return `<table>
    <thead><tr><th>Product</th><th>Slug</th><th class="num">On Hand</th><th class="num">Reserved</th><th class="num">Available</th><th>Level</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>`;
}

function renderRecentOrdersTable(orders: Order[]): string {
  if (orders.length === 0) {
    return `<div class="empty">No orders placed yet.</div>`;
  }

  const rows = orders
    .slice(0, 12)
    .map(
      (order) => `<tr>
        <td><code>${escapeHtml(order.id)}</code></td>
        <td>${statusBadge(order.status)}</td>
        <td class="num">${order.items.reduce((acc, item) => acc + item.quantity, 0)}</td>
        <td>${order.discountCode ? `<code>${escapeHtml(order.discountCode)}</code>` : "&mdash;"}</td>
        <td class="num">${formatMoney(order.total)}</td>
        <td class="num">${formatMoney(order.refundedTotal)}</td>
        <td>${escapeHtml(order.createdAt)}</td>
      </tr>`,
    )
    .join("");

  return `<table>
    <thead><tr><th>Order</th><th>Status</th><th class="num">Items</th><th>Discount</th><th class="num">Total</th><th class="num">Refunded</th><th>Created</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>`;
}

function renderAuditTable(entries: AuditEntry[]): string {
  if (entries.length === 0) {
    return `<div class="empty">No audit events recorded yet.</div>`;
  }

  const rows = entries
    .slice(0, 12)
    .map(
      (entry) => `<tr>
        <td class="num">#${entry.sequence}</td>
        <td>${statusBadge(entry.severity)}</td>
        <td><code>${escapeHtml(entry.action)}</code></td>
        <td>${escapeHtml(entry.actor)}</td>
        <td><code>${escapeHtml(entry.resourceType)}:${escapeHtml(entry.resourceId)}</code></td>
        <td>${escapeHtml(entry.timestamp)}</td>
      </tr>`,
    )
    .join("");

  return `<table>
    <thead><tr><th class="num">Seq</th><th>Severity</th><th>Action</th><th>Actor</th><th>Resource</th><th>Timestamp</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>`;
}

function renderDiagnosticsChecks(diagnostics: DiagnosticsReport): string {
  const rows = diagnostics.checks
    .map(
      (check) => `<tr>
        <td><code>${escapeHtml(check.name)}</code></td>
        <td>${statusBadge(check.status)}</td>
        <td>${escapeHtml(check.summary)}</td>
      </tr>`,
    )
    .join("");

  return `<table>
    <thead><tr><th>Check</th><th>Status</th><th>Summary</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>`;
}

export function renderAdminDashboardHtml(input: DashboardRenderInput): string {
  const { metrics, analytics, inventorySnapshot, diagnostics, webhooks, recentOrders, recentAudit } =
    input;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Commerce Ops Dashboard</title>
  <style>
    :root {
      color-scheme: light;
      --bg: #f8fafc;
      --surface: #ffffff;
      --border: #e2e8f0;
      --text: #0f172a;
      --muted: #64748b;
      --accent: #2563eb;
      --ok-bg: #dcfce7;
      --ok-fg: #166534;
      --warn-bg: #fef9c3;
      --warn-fg: #854d0e;
      --err-bg: #fee2e2;
      --err-fg: #991b1b;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: var(--bg);
      color: var(--text);
      line-height: 1.45;
    }
    header {
      background: var(--surface);
      border-bottom: 1px solid var(--border);
      padding: 16px 24px;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
    }
    header h1 { margin: 0; font-size: 1.25rem; }
    header .meta { color: var(--muted); font-size: 0.85rem; }
    nav { display: flex; flex-wrap: wrap; gap: 10px; font-size: 0.85rem; }
    nav a {
      color: var(--accent);
      text-decoration: none;
      padding: 4px 10px;
      border: 1px solid var(--border);
      border-radius: 6px;
      background: var(--bg);
    }
    main { max-width: 1280px; margin: 0 auto; padding: 20px 24px 40px; }
    .kpis {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
      gap: 14px;
      margin-bottom: 20px;
    }
    .card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 14px 16px;
    }
    .kpi-label { font-size: 0.78rem; color: var(--muted); text-transform: uppercase; letter-spacing: 0.04em; }
    .kpi-value { font-size: 1.55rem; font-weight: 700; margin-top: 4px; }
    .kpi-sub { font-size: 0.8rem; color: var(--muted); margin-top: 4px; }
    .grid-2 {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(420px, 1fr));
      gap: 16px;
      margin-bottom: 16px;
    }
    h2 { margin: 0 0 12px; font-size: 1rem; }
    table { width: 100%; border-collapse: collapse; font-size: 0.85rem; }
    th, td { padding: 8px 10px; border-bottom: 1px solid var(--border); text-align: left; }
    th { font-weight: 600; color: var(--muted); font-size: 0.78rem; text-transform: uppercase; }
    td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; }
    code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.8rem; }
    .badge {
      display: inline-block;
      padding: 2px 8px;
      border-radius: 999px;
      font-size: 0.75rem;
      font-weight: 600;
    }
    .badge-ok { background: var(--ok-bg); color: var(--ok-fg); }
    .badge-warn { background: var(--warn-bg); color: var(--warn-fg); }
    .badge-err { background: var(--err-bg); color: var(--err-fg); }
    .badge-neutral { background: #e2e8f0; color: #334155; }
    .empty { color: var(--muted); font-size: 0.88rem; padding: 12px 0; }
    .sparkline { width: 100%; height: 110px; display: block; }
  </style>
</head>
<body>
  <header>
    <div>
      <h1>Commerce Operations Dashboard ${statusBadge(diagnostics.status)}</h1>
      <div class="meta">Generated ${escapeHtml(metrics.generatedAt)} &middot; Uptime ${metrics.uptimeSeconds}s &middot; Node ${escapeHtml(diagnostics.runtime.nodeVersion)}</div>
    </div>
    <nav>
      <a href="/admin/metrics">Metrics JSON</a>
      <a href="/admin/analytics">Analytics JSON</a>
      <a href="/admin/audit">Audit Log</a>
      <a href="/admin/webhooks">Webhooks</a>
      <a href="/admin/diagnostics">Diagnostics</a>
      <a href="/admin/export/orders.csv">Orders CSV</a>
    </nav>
  </header>
  <main>
    <section class="kpis">
      <div class="card">
        <div class="kpi-label">Gross Revenue (GMV)</div>
        <div class="kpi-value">${formatMoney(analytics.revenue.grossMerchandiseValue)}</div>
        <div class="kpi-sub">Net ${formatMoney(analytics.revenue.netRevenue)} &middot; AOV ${formatMoney(analytics.revenue.averageOrderValue)}</div>
      </div>
      <div class="card">
        <div class="kpi-label">Orders</div>
        <div class="kpi-value">${analytics.funnel.totalOrders}</div>
        <div class="kpi-sub">Fulfilled ${analytics.funnel.fulfilledOrders} &middot; Cancelled ${analytics.funnel.cancelledOrders}</div>
      </div>
      <div class="card">
        <div class="kpi-label">Refund Rate</div>
        <div class="kpi-value">${formatPercent(analytics.revenue.refundRate)}</div>
        <div class="kpi-sub">${formatMoney(analytics.revenue.totalRefunded)} refunded</div>
      </div>
      <div class="card">
        <div class="kpi-label">Inventory Value</div>
        <div class="kpi-value">${formatMoney(inventorySnapshot.totalInventoryValue)}</div>
        <div class="kpi-sub">${inventorySnapshot.totalSkus} SKUs &middot; ${inventorySnapshot.totalUnitsAvailable} avail / ${inventorySnapshot.totalUnitsReserved} held</div>
      </div>
      <div class="card">
        <div class="kpi-label">HTTP Latency (p95)</div>
        <div class="kpi-value">${metrics.http.latency.p95Ms} ms</div>
        <div class="kpi-sub">${metrics.http.totalRequests} reqs &middot; ${formatPercent(metrics.http.errorRate)} errors</div>
      </div>
      <div class="card">
        <div class="kpi-label">Webhook Queue</div>
        <div class="kpi-value">${webhooks.queue.delivered} / ${webhooks.queue.total}</div>
        <div class="kpi-sub">${webhooks.queue.pending} pending &middot; ${webhooks.queue.deadLetter} dead-letter</div>
      </div>
    </section>

    <div class="grid-2">
      <section class="card">
        <h2>Revenue Time Series</h2>
        ${renderRevenueSparkline(analytics)}
      </section>
      <section class="card">
        <h2>Sales by Category</h2>
        ${renderCategoryTable(analytics)}
      </section>
    </div>

    <div class="grid-2">
      <section class="card">
        <h2>Health Diagnostics</h2>
        ${renderDiagnosticsChecks(diagnostics)}
      </section>
      <section class="card">
        <h2>Low-Stock Alerts</h2>
        ${renderLowStockTable(inventorySnapshot)}
      </section>
    </div>

    <section class="card" style="margin-bottom: 16px;">
      <h2>Recent Orders</h2>
      ${renderRecentOrdersTable(recentOrders)}
    </section>

    <section class="card">
      <h2>Recent Audit Trail</h2>
      ${renderAuditTable(recentAudit)}
    </section>
  </main>
</body>
</html>
`;
}
