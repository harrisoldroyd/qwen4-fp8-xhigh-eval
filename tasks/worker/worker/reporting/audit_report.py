"""Per-tenant financial valuation reconciliation and variance audit report builder."""

from __future__ import annotations

from dataclasses import dataclass

from .. import clock
from ..processors.routing_rules import RoutingRuleEngine
from ..processors.sku_catalog import SkuCatalogStore
from ..processors.tariff import TariffSchedule
from .ledger_format import format_cents
from .reconciliation import InventoryReconciler


@dataclass(frozen=True)
class AuditLineVariance:
    order_id: str
    sku: str
    quantity: int
    recorded_total_cents: int
    expected_total_cents: int
    variance_cents: int
    currency: str


@dataclass(frozen=True)
class TenantAuditReport:
    tenant_id: str
    generated_at: str
    order_lines_audited: int
    recorded_total_cents: int
    expected_total_cents: int
    variance_cents: int
    inventory_status: str
    status: str
    variances: list[AuditLineVariance]


class AuditReportBuilder:
    """Reconciles enriched order valuations against catalog prices and tariff schedules."""

    def __init__(
        self,
        store,
        *,
        catalog: SkuCatalogStore | None = None,
        tariffs: TariffSchedule | None = None,
        router: RoutingRuleEngine | None = None,
    ):
        self.store = store
        self.catalog = catalog or SkuCatalogStore(store)
        self.tariffs = tariffs or TariffSchedule()
        self.router = router or RoutingRuleEngine()
        self.reconciler = InventoryReconciler(store)

    def _region_for_zone(self, warehouse_zone: str) -> str:
        for profile in self.router.list_warehouses():
            if profile.zone == warehouse_zone:
                return profile.region
        return "US-EAST"

    def _expected_line_total_cents(
        self,
        *,
        unit_cost_cents: int,
        quantity: int,
        hs_code: str,
        region: str,
    ) -> int:
        valuation = self.tariffs.calculate_line_valuation(
            unit_cost_cents=unit_cost_cents,
            quantity=quantity,
            hs_code=hs_code,
            region=region,
        )
        return valuation.total_cents

    def build_tenant_report(
        self,
        tenant_id: str,
        *,
        region_override: str | None = None,
        now_dt=None,
    ) -> TenantAuditReport:
        """Audit all enriched order lines and inventory balances for ``tenant_id``."""

        moment = now_dt or clock.now()
        generated_at = clock.timestamp(moment)
        with self.store.read() as conn:
            rows = conn.execute(
                "SELECT order_id, sku, quantity, warehouse_zone, unit_cost_cents, "
                "total_cents, currency "
                "FROM enriched_orders WHERE tenant_id = ? ORDER BY id",
                (tenant_id,),
            ).fetchall()

        recorded_sum = 0
        expected_sum = 0
        variances: list[AuditLineVariance] = []

        for row in rows:
            sku = row["sku"]
            quantity = int(row["quantity"])
            unit_cost_cents = int(row["unit_cost_cents"])
            recorded_total = int(row["total_cents"])
            entry = self.catalog.get(tenant_id, sku)
            hs_code = entry.hs_code if entry is not None else "0000.00"
            region = (
                region_override
                if region_override is not None
                else self._region_for_zone(row["warehouse_zone"])
            )
            expected_total = self._expected_line_total_cents(
                unit_cost_cents=unit_cost_cents,
                quantity=quantity,
                hs_code=hs_code,
                region=region,
            )
            recorded_sum += recorded_total
            expected_sum += expected_total
            diff = recorded_total - expected_total
            if diff != 0:
                variances.append(
                    AuditLineVariance(
                        order_id=row["order_id"],
                        sku=sku,
                        quantity=quantity,
                        recorded_total_cents=recorded_total,
                        expected_total_cents=expected_total,
                        variance_cents=diff,
                        currency=row["currency"],
                    )
                )

        inv_check = self.reconciler.reconcile_tenant(tenant_id)
        total_variance = recorded_sum - expected_sum
        overall_ok = (
            total_variance == 0
            and not variances
            and inv_check["status"] == "ok"
        )
        return TenantAuditReport(
            tenant_id=tenant_id,
            generated_at=generated_at,
            order_lines_audited=len(rows),
            recorded_total_cents=recorded_sum,
            expected_total_cents=expected_sum,
            variance_cents=total_variance,
            inventory_status=inv_check["status"],
            status="balanced" if overall_ok else "discrepancy",
            variances=variances,
        )

    def to_dict(self, report: TenantAuditReport) -> dict:
        """Convert a ``TenantAuditReport`` into a JSON-serializable dictionary."""

        return {
            "tenant_id": report.tenant_id,
            "generated_at": report.generated_at,
            "order_lines_audited": report.order_lines_audited,
            "recorded_total_cents": report.recorded_total_cents,
            "expected_total_cents": report.expected_total_cents,
            "variance_cents": report.variance_cents,
            "recorded_formatted": format_cents(report.recorded_total_cents),
            "expected_formatted": format_cents(report.expected_total_cents),
            "inventory_status": report.inventory_status,
            "status": report.status,
            "variances": [
                {
                    "order_id": item.order_id,
                    "sku": item.sku,
                    "quantity": item.quantity,
                    "recorded_total_cents": item.recorded_total_cents,
                    "expected_total_cents": item.expected_total_cents,
                    "variance_cents": item.variance_cents,
                    "currency": item.currency,
                }
                for item in report.variances
            ],
        }
