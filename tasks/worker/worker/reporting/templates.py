"""Reusable operational KPI calculators and structured report section templates."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime

from .. import clock


@dataclass(frozen=True)
class FillRateKPI:
    requested_units: int
    allocated_units: int
    backordered_units: int
    fill_rate_pct: float


@dataclass(frozen=True)
class AgingBuckets:
    under_1h: int
    one_to_24h: int
    over_24h: int


def compute_fill_rate(
    allocated_units: int, backordered_units: int
) -> FillRateKPI:
    """Compute fulfilment fill rate from allocated and remaining backorder units."""

    alloc = max(0, int(allocated_units))
    bo = max(0, int(backordered_units))
    requested = alloc + bo
    if requested == 0:
        rate = 100.0
    else:
        rate = round((float(alloc) / float(requested)) * 100.0, 2)
    return FillRateKPI(
        requested_units=requested,
        allocated_units=alloc,
        backordered_units=bo,
        fill_rate_pct=rate,
    )


def compute_backorder_aging(
    backorder_rows: list[dict], now_dt: datetime | None = None
) -> AgingBuckets:
    """Group open backorders into age buckets relative to ``now_dt``."""

    moment = now_dt or clock.now()
    under_1h = 0
    one_to_24h = 0
    over_24h = 0
    for row in backorder_rows:
        if row.get("status") != "pending":
            continue
        created = clock.parse(row["created_at"])
        age_sec = max(0.0, (moment - created).total_seconds())
        if age_sec < 3600.0:
            under_1h += 1
        elif age_sec < 86400.0:
            one_to_24h += 1
        else:
            over_24h += 1
    return AgingBuckets(
        under_1h=under_1h,
        one_to_24h=one_to_24h,
        over_24h=over_24h,
    )


def summarize_allocation_statuses(allocation_rows: list[dict]) -> dict[str, int]:
    """Count allocation units grouped by lifecycle status."""

    totals: dict[str, int] = {}
    for row in allocation_rows:
        status = str(row.get("status") or "unknown")
        totals[status] = totals.get(status, 0) + int(row.get("quantity") or 0)
    return dict(sorted(totals.items()))


def build_section(title: str, metrics: dict[str, object]) -> dict:
    """Construct a normalized report section dictionary."""

    return {
        "title": title,
        "metrics": dict(metrics),
    }


def compute_inventory_turn_ratio(
    fulfilled_units: int, current_on_hand: int
) -> float:
    """Compute a simple inventory turn ratio over current available stock."""

    on_hand = max(0, int(current_on_hand))
    fulfilled = max(0, int(fulfilled_units))
    if on_hand == 0:
        return float(fulfilled) if fulfilled > 0 else 0.0
    return round(float(fulfilled) / float(on_hand), 3)
