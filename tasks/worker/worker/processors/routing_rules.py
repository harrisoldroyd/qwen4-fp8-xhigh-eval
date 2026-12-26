"""Declarative warehouse zone routing and carrier service-level selection."""

from __future__ import annotations

from dataclasses import dataclass

from ..errors import RoutingError


@dataclass(frozen=True)
class WarehouseProfile:
    zone: str
    region: str
    supports_hazmat: bool = False
    supports_cold_chain: bool = False
    max_parcel_grams: int = 30000
    priority: int = 10


@dataclass(frozen=True)
class RoutingDecision:
    warehouse_zone: str
    region: str
    carrier_service: str
    estimated_transit_days: int
    total_weight_grams: int


DEFAULT_WAREHOUSES: tuple[WarehouseProfile, ...] = (
    WarehouseProfile(
        zone="WH-EAST-1",
        region="US-EAST",
        supports_hazmat=True,
        supports_cold_chain=True,
        max_parcel_grams=45000,
        priority=1,
    ),
    WarehouseProfile(
        zone="WH-WEST-1",
        region="US-WEST",
        supports_hazmat=True,
        supports_cold_chain=False,
        max_parcel_grams=35000,
        priority=2,
    ),
    WarehouseProfile(
        zone="WH-CENTRAL-1",
        region="US-CENTRAL",
        supports_hazmat=False,
        supports_cold_chain=True,
        max_parcel_grams=50000,
        priority=3,
    ),
    WarehouseProfile(
        zone="WH-EU-1",
        region="EU-WEST",
        supports_hazmat=True,
        supports_cold_chain=True,
        max_parcel_grams=30000,
        priority=4,
    ),
)


class RoutingRuleEngine:
    """Selects optimal warehouse zone and carrier tier for outbound order lines."""

    def __init__(self, warehouses: list[WarehouseProfile] | None = None):
        profiles = warehouses if warehouses is not None else list(DEFAULT_WAREHOUSES)
        self._warehouses: dict[str, WarehouseProfile] = {
            w.zone: w for w in profiles
        }

    def register_warehouse(self, profile: WarehouseProfile) -> None:
        """Add or update a warehouse capability profile."""

        self._warehouses[profile.zone] = profile

    def list_warehouses(self) -> list[WarehouseProfile]:
        """Return registered warehouses ordered by priority then zone code."""

        return sorted(
            self._warehouses.values(), key=lambda w: (w.priority, w.zone)
        )

    def select_route(
        self,
        *,
        destination_region: str,
        total_weight_grams: int,
        hazard_class: str = "none",
        expedited: bool = False,
        zone_stock: dict[str, int] | None = None,
        required_qty: int = 1,
    ) -> RoutingDecision:
        """Choose the best eligible warehouse zone and carrier service level."""

        region = (destination_region or "US-EAST").strip().upper()
        hazard = (hazard_class or "none").strip().lower()
        needs_hazmat = hazard in {"flammable", "lithium", "corrosive", "hazmat"}
        needs_cold = hazard in {"cold", "perishable", "refrigerated"}

        candidates: list[tuple[int, int, int, WarehouseProfile]] = []
        for profile in self._warehouses.values():
            if needs_hazmat and not profile.supports_hazmat:
                continue
            if needs_cold and not profile.supports_cold_chain:
                continue
            if total_weight_grams > profile.max_parcel_grams and not self._allow_freight(
                total_weight_grams
            ):
                continue
            has_stock = 0
            if zone_stock is not None:
                avail = zone_stock.get(profile.zone, 0)
                has_stock = 0 if avail >= required_qty else 1
            region_penalty = 0 if profile.region == region else 1
            candidates.append((has_stock, region_penalty, profile.priority, profile))

        if not candidates:
            raise RoutingError(
                f"no warehouse supports region={region} hazard={hazard} "
                f"weight={total_weight_grams}g"
            )

        candidates.sort(key=lambda item: (item[0], item[1], item[2], item[3].zone))
        chosen = candidates[0][3]
        same_region = chosen.region == region
        carrier, transit_days = self._select_carrier(
            total_weight_grams=total_weight_grams,
            needs_hazmat=needs_hazmat,
            expedited=expedited,
            same_region=same_region,
        )
        return RoutingDecision(
            warehouse_zone=chosen.zone,
            region=chosen.region,
            carrier_service=carrier,
            estimated_transit_days=transit_days,
            total_weight_grams=int(total_weight_grams),
        )

    def _allow_freight(self, weight_grams: int) -> bool:
        return weight_grams <= 500000

    def _select_carrier(
        self,
        *,
        total_weight_grams: int,
        needs_hazmat: bool,
        expedited: bool,
        same_region: bool,
    ) -> tuple[str, int]:
        if total_weight_grams > 30000:
            return ("ltl_freight", 4 if same_region else 6)
        if needs_hazmat:
            return ("ground_hazmat", 3 if same_region else 5)
        if expedited:
            return ("air_express", 1 if same_region else 2)
        if total_weight_grams <= 1000:
            return ("parcel_light", 2 if same_region else 4)
        return ("ground_standard", 2 if same_region else 5)
