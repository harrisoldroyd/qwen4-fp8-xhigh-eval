"""Customs duty, regional tax and handling fee schedules using exact Decimal math."""

from __future__ import annotations

from dataclasses import dataclass
from decimal import Decimal, ROUND_HALF_UP

DEFAULT_DUTY_RATE = Decimal("0.045")
DEFAULT_TAX_RATE = Decimal("0.0625")
DEFAULT_HANDLING_RATE = Decimal("0.015")

HS_DUTY_SCHEDULE: dict[str, Decimal] = {
    "0000.00": Decimal("0.000"),
    "3926.90": Decimal("0.053"),
    "7318.15": Decimal("0.075"),
    "8471.30": Decimal("0.000"),
    "8481.80": Decimal("0.065"),
    "8504.40": Decimal("0.035"),
    "8544.42": Decimal("0.055"),
    "9031.80": Decimal("0.025"),
}

REGION_TAX_SCHEDULE: dict[str, Decimal] = {
    "US-EAST": Decimal("0.0625"),
    "US-WEST": Decimal("0.0825"),
    "US-CENTRAL": Decimal("0.0700"),
    "EU-WEST": Decimal("0.2000"),
    "EU-CENTRAL": Decimal("0.1900"),
    "UK": Decimal("0.2000"),
    "APAC": Decimal("0.1000"),
}


@dataclass(frozen=True)
class TariffRate:
    hs_code: str
    region: str
    duty_rate: Decimal
    tax_rate: Decimal
    handling_rate: Decimal


@dataclass(frozen=True)
class LineValuation:
    subtotal_cents: int
    duty_cents: int
    tax_cents: int
    handling_cents: int
    total_cents: int


def quantize_cents(amount: Decimal) -> int:
    """Round a Decimal cent value to integer cents using accounting half-up."""

    return int(amount.quantize(Decimal("1"), rounding=ROUND_HALF_UP))


class TariffSchedule:
    """Resolves HS-code duty and regional tax rates and computes landed line totals."""

    def __init__(
        self,
        *,
        duty_overrides: dict[str, Decimal] | None = None,
        tax_overrides: dict[str, Decimal] | None = None,
        handling_rate: Decimal = DEFAULT_HANDLING_RATE,
    ):
        self._duty = dict(HS_DUTY_SCHEDULE)
        if duty_overrides:
            for code, rate in duty_overrides.items():
                self._duty[code.strip()] = Decimal(str(rate))
        self._tax = dict(REGION_TAX_SCHEDULE)
        if tax_overrides:
            for region, rate in tax_overrides.items():
                self._tax[region.strip().upper()] = Decimal(str(rate))
        self.handling_rate = Decimal(str(handling_rate))

    def rate_for(self, hs_code: str, region: str) -> TariffRate:
        """Look up the effective duty, tax and handling rates for an HS code and region."""

        clean_hs = (hs_code or "0000.00").strip()
        clean_region = (region or "US-EAST").strip().upper()
        duty = self._duty.get(clean_hs, DEFAULT_DUTY_RATE)
        tax = self._tax.get(clean_region, DEFAULT_TAX_RATE)
        return TariffRate(
            hs_code=clean_hs,
            region=clean_region,
            duty_rate=duty,
            tax_rate=tax,
            handling_rate=self.handling_rate,
        )

    def calculate_line_valuation(
        self,
        *,
        unit_cost_cents: int,
        quantity: int,
        hs_code: str = "0000.00",
        region: str = "US-EAST",
    ) -> LineValuation:
        """Compute exact landed cost components in integer cents (ROUND_HALF_UP)."""

        if unit_cost_cents < 0:
            raise ValueError("unit_cost_cents cannot be negative")
        if quantity < 0:
            raise ValueError("quantity cannot be negative")
        rate = self.rate_for(hs_code, region)
        subtotal = Decimal(unit_cost_cents) * Decimal(quantity)
        duty = quantize_cents(subtotal * rate.duty_rate)
        taxable_base = subtotal + Decimal(duty)
        tax = quantize_cents(taxable_base * rate.tax_rate)
        handling = quantize_cents(subtotal * rate.handling_rate)
        subtotal_int = int(subtotal)
        return LineValuation(
            subtotal_cents=subtotal_int,
            duty_cents=duty,
            tax_cents=tax,
            handling_cents=handling,
            total_cents=subtotal_int + duty + tax + handling,
        )

    def register_hs_rate(self, hs_code: str, duty_rate: Decimal | str) -> None:
        """Add or update a customs duty rate for an HS classification code."""

        rate = Decimal(str(duty_rate))
        if rate < 0:
            raise ValueError("duty_rate cannot be negative")
        self._duty[hs_code.strip()] = rate

    def list_regions(self) -> list[str]:
        """Return sorted supported tax regions."""

        return sorted(self._tax)
