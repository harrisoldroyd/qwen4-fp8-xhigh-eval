"""CSV, NDJSON and Markdown summary exporters with archive tracking."""

from __future__ import annotations

import json
from pathlib import Path

from .. import clock
from ..config import WorkerConfig
from .audit_report import AuditReportBuilder
from .digest import DigestBuilder, OperationalDigest
from .ledger_format import format_cents, render_csv_text, render_markdown_table
from .retention import ReportRetentionCatalog


class SummaryExporter:
    """Renders daily fulfilment and audit summaries in CSV, NDJSON and Markdown."""

    def __init__(self, store, config: WorkerConfig | None = None):
        self.store = store
        self.config = config or WorkerConfig()
        self.digests = DigestBuilder(store, self.config)
        self.audits = AuditReportBuilder(store)
        self.archives = ReportRetentionCatalog(store, self.config)

    def _inventory_rows(self, tenant_id: str) -> list[dict]:
        with self.store.read() as conn:
            rows = conn.execute(
                "SELECT i.sku, i.quantity, i.version, i.updated_at, "
                "COALESCE(c.unit_cost_cents, 0) AS unit_cost_cents, "
                "COALESCE(c.currency, 'USD') AS currency "
                "FROM inventory i "
                "LEFT JOIN sku_catalog c "
                "  ON c.tenant_id = i.tenant_id AND c.sku = i.sku "
                "WHERE i.tenant_id = ? ORDER BY i.sku",
                (tenant_id,),
            ).fetchall()
        return [dict(row) for row in rows]

    def export_csv(
        self,
        tenant_id: str,
        *,
        destination: str | Path | None = None,
        record_archive: bool = True,
        now_dt=None,
    ) -> str:
        """Export a tenant's inventory & valuation snapshot as CSV."""

        moment = now_dt or clock.now()
        rows = self._inventory_rows(tenant_id)
        headers = [
            "tenant_id",
            "sku",
            "quantity",
            "version",
            "unit_cost_cents",
            "currency",
            "updated_at",
        ]
        table_rows = [
            [
                tenant_id,
                r["sku"],
                r["quantity"],
                r["version"],
                r["unit_cost_cents"],
                r["currency"],
                r["updated_at"],
            ]
            for r in rows
        ]
        payload = render_csv_text(headers, table_rows)
        if destination is not None:
            out = Path(destination)
            out.parent.mkdir(parents=True, exist_ok=True)
            out.write_text(payload, encoding="utf-8")
        if record_archive:
            self.archives.record_export(
                tenant_id, "daily_summary", "csv", payload, len(rows), now_dt=moment
            )
        return payload

    def export_ndjson(
        self,
        tenant_id: str,
        *,
        destination: str | Path | None = None,
        record_archive: bool = True,
        now_dt=None,
    ) -> str:
        """Export a tenant's inventory rows as newline-delimited JSON."""

        moment = now_dt or clock.now()
        rows = self._inventory_rows(tenant_id)
        lines = [
            json.dumps(
                {
                    "tenant_id": tenant_id,
                    "sku": r["sku"],
                    "quantity": int(r["quantity"]),
                    "version": int(r["version"]),
                    "unit_cost_cents": int(r["unit_cost_cents"]),
                    "currency": r["currency"],
                    "updated_at": r["updated_at"],
                },
                sort_keys=True,
            )
            for r in rows
        ]
        payload = ("\n".join(lines) + "\n") if lines else ""
        if destination is not None:
            out = Path(destination)
            out.parent.mkdir(parents=True, exist_ok=True)
            out.write_text(payload, encoding="utf-8")
        if record_archive:
            self.archives.record_export(
                tenant_id, "daily_summary", "ndjson", payload, len(rows), now_dt=moment
            )
        return payload

    def export_markdown(
        self,
        tenant_id: str,
        *,
        destination: str | Path | None = None,
        record_archive: bool = True,
        now_dt=None,
    ) -> str:
        """Export a human-readable Markdown daily fulfilment and audit report."""

        moment = now_dt or clock.now()
        digest = self.digests.build(tenant_id=tenant_id, now_dt=moment)
        audit = self.audits.build_tenant_report(tenant_id, now_dt=moment)
        rows = self._inventory_rows(tenant_id)
        md = self._format_markdown(tenant_id, digest, audit, rows)
        if destination is not None:
            out = Path(destination)
            out.parent.mkdir(parents=True, exist_ok=True)
            out.write_text(md, encoding="utf-8")
        if record_archive:
            self.archives.record_export(
                tenant_id, "daily_summary", "markdown", md, len(rows), now_dt=moment
            )
        return md

    def _format_markdown(
        self,
        tenant_id: str,
        digest: OperationalDigest,
        audit,
        rows: list[dict],
    ) -> str:
        kpi_table = render_markdown_table(
            ["Metric", "Value"],
            [
                ["Tenant", tenant_id],
                ["Generated At", digest.generated_at],
                ["SKUs Tracked", digest.inventory_skus],
                ["Total On Hand", digest.total_on_hand],
                ["Fill Rate", f"{digest.fill_rate_pct:.2f}%"],
                ["Open Backorders", digest.open_backorders],
                ["Open Alerts", digest.open_alerts],
                ["Audit Status", audit.status],
                ["Recorded Valuation", format_cents(audit.recorded_total_cents)],
                ["Valuation Variance", format_cents(audit.variance_cents)],
            ],
        )
        inv_table = render_markdown_table(
            ["SKU", "Quantity", "Version", "Unit Cost"],
            [
                [
                    r["sku"],
                    r["quantity"],
                    r["version"],
                    format_cents(int(r["unit_cost_cents"]), r["currency"]),
                ]
                for r in rows
            ],
        )
        return (
            f"# Fulfilment Daily Summary — {tenant_id}\n\n"
            f"## Key Metrics\n\n{kpi_table}\n\n"
            f"## Inventory Snapshot\n\n{inv_table}\n"
        )
