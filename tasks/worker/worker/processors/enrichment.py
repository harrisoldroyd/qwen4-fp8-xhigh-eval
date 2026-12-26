"""Warehouse lot tracking, order routing enrichment and landed-cost valuation."""

from __future__ import annotations

from dataclasses import dataclass

from .. import clock
from .normalizer import Normalizer
from .routing_rules import RoutingDecision, RoutingRuleEngine
from .sku_catalog import SkuCatalogStore
from .tariff import LineValuation, TariffSchedule


@dataclass(frozen=True)
class LotStockRecord:
    lot_id: int
    tenant_id: str
    sku: str
    warehouse_zone: str
    lot_code: str | None
    quantity: int
    unit_weight_grams: int
    updated_at: str


@dataclass(frozen=True)
class EnrichedOrderRecord:
    tenant_id: str
    order_id: str
    sku: str
    quantity: int
    routing: RoutingDecision
    valuation: LineValuation
    currency: str
    created_at: str


class EnrichmentService:
    """Enriches orders with warehouse routing, tariffs, weights and lot-level stock."""

    def __init__(
        self,
        store,
        *,
        catalog: SkuCatalogStore | None = None,
        router: RoutingRuleEngine | None = None,
        tariffs: TariffSchedule | None = None,
        normalizer: Normalizer | None = None,
    ):
        self.store = store
        self.normalizer = normalizer or Normalizer()
        self.catalog = catalog or SkuCatalogStore(store, normalizer=self.normalizer)
        self.router = router or RoutingRuleEngine()
        self.tariffs = tariffs or TariffSchedule()

    def upsert_lot_stock(
        self,
        tenant_id: str,
        sku: str,
        warehouse_zone: str,
        quantity: int,
        *,
        lot_code: str | None = None,
        unit_weight_grams: int = 0,
        now_dt=None,
    ) -> dict:
        """Record or update available stock for a SKU inside a warehouse zone/lot."""

        if quantity < 0:
            raise ValueError("lot quantity cannot be negative")
        canonical_sku = self.normalizer.normalize_sku(sku)
        clean_zone = warehouse_zone.strip().upper()
        clean_lot = lot_code.strip() if lot_code is not None and lot_code.strip() else None
        moment = now_dt or clock.now()
        now_iso = clock.timestamp(moment)
        with self.store.transaction() as conn:
            conn.execute(
                "INSERT INTO warehouse_lots "
                "(tenant_id, sku, warehouse_zone, lot_code, quantity, "
                " unit_weight_grams, updated_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?) "
                "ON CONFLICT(tenant_id, sku, warehouse_zone, lot_code) DO UPDATE SET "
                "quantity = excluded.quantity, "
                "unit_weight_grams = excluded.unit_weight_grams, "
                "updated_at = excluded.updated_at",
                (
                    tenant_id,
                    canonical_sku,
                    clean_zone,
                    clean_lot,
                    int(quantity),
                    int(unit_weight_grams),
                    now_iso,
                ),
            )
        return {
            "tenant_id": tenant_id,
            "sku": canonical_sku,
            "warehouse_zone": clean_zone,
            "lot_code": clean_lot,
            "quantity": int(quantity),
            "updated_at": now_iso,
        }

    def get_zone_stock(
        self, tenant_id: str, sku: str, warehouse_zone: str | None = None
    ) -> dict[str, int]:
        """Return total lot-tracked stock grouped by warehouse zone for a SKU."""

        canonical_sku = self.normalizer.normalize_sku(sku)
        with self.store.read() as conn:
            if warehouse_zone is not None:
                rows = conn.execute(
                    "SELECT warehouse_zone, SUM(quantity) AS total "
                    "FROM warehouse_lots "
                    "WHERE tenant_id = ? AND sku = ? AND warehouse_zone = ? "
                    "GROUP BY warehouse_zone",
                    (tenant_id, canonical_sku, warehouse_zone.strip().upper()),
                ).fetchall()
            else:
                rows = conn.execute(
                    "SELECT warehouse_zone, SUM(quantity) AS total "
                    "FROM warehouse_lots "
                    "WHERE tenant_id = ? AND sku = ? "
                    "GROUP BY warehouse_zone ORDER BY warehouse_zone",
                    (tenant_id, canonical_sku),
                ).fetchall()
        return {row["warehouse_zone"]: int(row["total"]) for row in rows}

    def total_lot_stock(self, tenant_id: str, sku: str) -> int:
        """Return aggregate lot-tracked quantity for ``(tenant_id, sku)``."""

        return sum(self.get_zone_stock(tenant_id, sku).values())

    def list_lots(
        self, tenant_id: str, sku: str | None = None
    ) -> list[LotStockRecord]:
        """List individual warehouse lot rows for a tenant (optionally one SKU)."""

        with self.store.read() as conn:
            if sku is not None:
                canonical = self.normalizer.normalize_sku(sku)
                rows = conn.execute(
                    "SELECT id, tenant_id, sku, warehouse_zone, lot_code, "
                    "quantity, unit_weight_grams, updated_at "
                    "FROM warehouse_lots "
                    "WHERE tenant_id = ? AND sku = ? "
                    "ORDER BY warehouse_zone, lot_code, id",
                    (tenant_id, canonical),
                ).fetchall()
            else:
                rows = conn.execute(
                    "SELECT id, tenant_id, sku, warehouse_zone, lot_code, "
                    "quantity, unit_weight_grams, updated_at "
                    "FROM warehouse_lots "
                    "WHERE tenant_id = ? "
                    "ORDER BY sku, warehouse_zone, lot_code, id",
                    (tenant_id,),
                ).fetchall()
        return [
            LotStockRecord(
                lot_id=int(row["id"]),
                tenant_id=row["tenant_id"],
                sku=row["sku"],
                warehouse_zone=row["warehouse_zone"],
                lot_code=row["lot_code"],
                quantity=int(row["quantity"]),
                unit_weight_grams=int(row["unit_weight_grams"]),
                updated_at=row["updated_at"],
            )
            for row in rows
        ]

    def enrich_order_line(
        self,
        tenant_id: str,
        order_id: str,
        sku: str,
        quantity: int,
        *,
        destination_region: str = "US-EAST",
        expedited: bool = False,
        now_dt=None,
    ) -> EnrichedOrderRecord:
        """Compute routing, weight and landed valuation for an order line and persist it."""

        if quantity <= 0:
            raise ValueError("quantity must be positive")
        canonical_sku = self.normalizer.normalize_sku(sku)
        entry = self.catalog.get(tenant_id, canonical_sku)
        unit_weight = entry.unit_weight_grams if entry is not None else 250
        unit_cost = entry.unit_cost_cents if entry is not None else 0
        hs_code = entry.hs_code if entry is not None else "0000.00"
        hazard = entry.hazard_class if entry is not None else "none"
        currency = entry.currency if entry is not None else "USD"

        total_weight = unit_weight * int(quantity)
        zone_stock = self.get_zone_stock(tenant_id, canonical_sku)
        routing = self.router.select_route(
            destination_region=destination_region,
            total_weight_grams=total_weight,
            hazard_class=hazard,
            expedited=expedited,
            zone_stock=zone_stock or None,
            required_qty=int(quantity),
        )
        valuation = self.tariffs.calculate_line_valuation(
            unit_cost_cents=unit_cost,
            quantity=int(quantity),
            hs_code=hs_code,
            region=destination_region,
        )
        moment = now_dt or clock.now()
        now_iso = clock.timestamp(moment)
        with self.store.transaction() as conn:
            conn.execute(
                "INSERT INTO enriched_orders "
                "(tenant_id, order_id, sku, quantity, warehouse_zone, carrier_service, "
                " unit_cost_cents, duty_cents, tax_cents, handling_cents, total_cents, "
                " currency, weight_grams, created_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    tenant_id,
                    order_id,
                    canonical_sku,
                    int(quantity),
                    routing.warehouse_zone,
                    routing.carrier_service,
                    unit_cost,
                    valuation.duty_cents,
                    valuation.tax_cents,
                    valuation.handling_cents,
                    valuation.total_cents,
                    currency,
                    total_weight,
                    now_iso,
                ),
            )
        return EnrichedOrderRecord(
            tenant_id=tenant_id,
            order_id=order_id,
            sku=canonical_sku,
            quantity=int(quantity),
            routing=routing,
            valuation=valuation,
            currency=currency,
            created_at=now_iso,
        )

    def list_enriched_orders(
        self, tenant_id: str, order_id: str | None = None
    ) -> list[dict]:
        """Return persisted enriched order lines for a tenant."""

        with self.store.read() as conn:
            if order_id is not None:
                rows = conn.execute(
                    "SELECT * FROM enriched_orders "
                    "WHERE tenant_id = ? AND order_id = ? ORDER BY id",
                    (tenant_id, order_id),
                ).fetchall()
            else:
                rows = conn.execute(
                    "SELECT * FROM enriched_orders "
                    "WHERE tenant_id = ? ORDER BY id",
                    (tenant_id,),
                ).fetchall()
        return [dict(row) for row in rows]
