"""Per-tenant SKU catalog persistence for weights, costs, HS codes and hazard metadata."""

from __future__ import annotations

from dataclasses import dataclass

from .. import clock
from .normalizer import Normalizer


@dataclass(frozen=True)
class SkuCatalogEntry:
    tenant_id: str
    sku: str
    canonical_sku: str
    description: str
    unit_of_measure: str
    case_pack: int
    unit_weight_grams: int
    unit_cost_cents: int
    currency: str
    hs_code: str
    hazard_class: str
    updated_at: str


class SkuCatalogStore:
    """Stores and queries SKU product specifications backed by ``sku_catalog``."""

    def __init__(self, store, normalizer: Normalizer | None = None):
        self.store = store
        self.normalizer = normalizer or Normalizer()

    def upsert(
        self,
        tenant_id: str,
        sku: str,
        *,
        description: str = "",
        unit_of_measure: str = "EA",
        case_pack: int = 1,
        unit_weight_grams: int = 0,
        unit_cost_cents: int = 0,
        currency: str = "USD",
        hs_code: str = "0000.00",
        hazard_class: str = "none",
        now_dt=None,
    ) -> SkuCatalogEntry:
        """Insert or update a SKU catalog entry."""

        canonical = self.normalizer.normalize_sku(sku)
        uom = self.normalizer.normalize_uom(unit_of_measure)
        curr = self.normalizer.normalize_currency(currency)
        if case_pack <= 0:
            raise ValueError("case_pack must be positive")
        if unit_weight_grams < 0 or unit_cost_cents < 0:
            raise ValueError("weight and cost must be non-negative")
        moment = now_dt or clock.now()
        now_iso = clock.timestamp(moment)
        with self.store.transaction() as conn:
            conn.execute(
                "INSERT INTO sku_catalog "
                "(tenant_id, sku, canonical_sku, description, unit_of_measure, "
                " case_pack, unit_weight_grams, unit_cost_cents, currency, "
                " hs_code, hazard_class, updated_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) "
                "ON CONFLICT(tenant_id, sku) DO UPDATE SET "
                "canonical_sku = excluded.canonical_sku, "
                "description = excluded.description, "
                "unit_of_measure = excluded.unit_of_measure, "
                "case_pack = excluded.case_pack, "
                "unit_weight_grams = excluded.unit_weight_grams, "
                "unit_cost_cents = excluded.unit_cost_cents, "
                "currency = excluded.currency, "
                "hs_code = excluded.hs_code, "
                "hazard_class = excluded.hazard_class, "
                "updated_at = excluded.updated_at",
                (
                    tenant_id,
                    canonical,
                    canonical,
                    description.strip(),
                    uom,
                    int(case_pack),
                    int(unit_weight_grams),
                    int(unit_cost_cents),
                    curr,
                    hs_code.strip(),
                    hazard_class.strip().lower() or "none",
                    now_iso,
                ),
            )
        return SkuCatalogEntry(
            tenant_id=tenant_id,
            sku=canonical,
            canonical_sku=canonical,
            description=description.strip(),
            unit_of_measure=uom,
            case_pack=int(case_pack),
            unit_weight_grams=int(unit_weight_grams),
            unit_cost_cents=int(unit_cost_cents),
            currency=curr,
            hs_code=hs_code.strip(),
            hazard_class=hazard_class.strip().lower() or "none",
            updated_at=now_iso,
        )

    def get(self, tenant_id: str, sku: str) -> SkuCatalogEntry | None:
        """Retrieve a SKU catalog entry by canonicalized SKU code."""

        canonical = self.normalizer.normalize_sku(sku)
        with self.store.read() as conn:
            row = conn.execute(
                "SELECT tenant_id, sku, canonical_sku, description, unit_of_measure, "
                "case_pack, unit_weight_grams, unit_cost_cents, currency, "
                "hs_code, hazard_class, updated_at "
                "FROM sku_catalog WHERE tenant_id = ? AND sku = ?",
                (tenant_id, canonical),
            ).fetchone()
        if row is None:
            return None
        return self._to_entry(row)

    def list_for_tenant(self, tenant_id: str) -> list[SkuCatalogEntry]:
        """Return all catalog entries registered for ``tenant_id``."""

        with self.store.read() as conn:
            rows = conn.execute(
                "SELECT tenant_id, sku, canonical_sku, description, unit_of_measure, "
                "case_pack, unit_weight_grams, unit_cost_cents, currency, "
                "hs_code, hazard_class, updated_at "
                "FROM sku_catalog WHERE tenant_id = ? ORDER BY sku",
                (tenant_id,),
            ).fetchall()
        return [self._to_entry(row) for row in rows]

    def bulk_upsert(
        self, tenant_id: str, entries: list[dict], now_dt=None
    ) -> int:
        """Upsert a list of SKU metadata dictionaries and return the count."""

        count = 0
        for item in entries:
            self.upsert(
                tenant_id,
                item["sku"],
                description=item.get("description", ""),
                unit_of_measure=item.get("unit_of_measure", "EA"),
                case_pack=int(item.get("case_pack", 1)),
                unit_weight_grams=int(item.get("unit_weight_grams", 0)),
                unit_cost_cents=int(item.get("unit_cost_cents", 0)),
                currency=item.get("currency", "USD"),
                hs_code=item.get("hs_code", "0000.00"),
                hazard_class=item.get("hazard_class", "none"),
                now_dt=now_dt,
            )
            count += 1
        return count

    def _to_entry(self, row) -> SkuCatalogEntry:
        return SkuCatalogEntry(
            tenant_id=row["tenant_id"],
            sku=row["sku"],
            canonical_sku=row["canonical_sku"],
            description=row["description"],
            unit_of_measure=row["unit_of_measure"],
            case_pack=int(row["case_pack"]),
            unit_weight_grams=int(row["unit_weight_grams"]),
            unit_cost_cents=int(row["unit_cost_cents"]),
            currency=row["currency"],
            hs_code=row["hs_code"],
            hazard_class=row["hazard_class"],
            updated_at=row["updated_at"],
        )
