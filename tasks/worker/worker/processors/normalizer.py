"""SKU, currency and unit-of-measure canonicalization and record validation."""

from __future__ import annotations

import re
from dataclasses import dataclass
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP

from ..errors import NormalizationError
from ..feed import FeedRow

SKU_PATTERN = re.compile(r"^[A-Z0-9][A-Z0-9._-]{0,63}$")

SUPPORTED_CURRENCIES: dict[str, Decimal] = {
    "USD": Decimal("1.0000"),
    "EUR": Decimal("1.0800"),
    "GBP": Decimal("1.2700"),
    "CAD": Decimal("0.7400"),
    "JPY": Decimal("0.0067"),
}

UOM_ALIASES: dict[str, str] = {
    "EA": "EA",
    "EACH": "EA",
    "UNIT": "EA",
    "PCS": "EA",
    "PACK": "PACK",
    "PK": "PACK",
    "CASE": "CASE",
    "CS": "CASE",
    "BOX": "CASE",
    "PALLET": "PALLET",
    "PLT": "PALLET",
}

WEIGHT_TO_GRAMS: dict[str, Decimal] = {
    "G": Decimal("1"),
    "GRAM": Decimal("1"),
    "GRAMS": Decimal("1"),
    "KG": Decimal("1000"),
    "KILOGRAM": Decimal("1000"),
    "LB": Decimal("453.59237"),
    "LBS": Decimal("453.59237"),
    "OZ": Decimal("28.349523125"),
}


@dataclass(frozen=True)
class NormalizedOrderLine:
    sku: str
    quantity: int
    unit_of_measure: str
    unit_cost_cents: int
    currency: str
    weight_grams: int


class Normalizer:
    """Canonicalizes inbound supplier feeds and order line specifications."""

    def __init__(self, sku_aliases: dict[str, str] | None = None):
        self._aliases: dict[str, str] = {
            k.strip().upper(): v.strip().upper()
            for k, v in (sku_aliases or {}).items()
        }

    def register_alias(self, supplier_sku: str, canonical_sku: str) -> None:
        """Map a supplier-specific SKU identifier to its canonical SKU."""

        source = supplier_sku.strip().upper()
        target = self.normalize_sku(canonical_sku)
        if not source:
            raise NormalizationError("supplier alias cannot be empty")
        self._aliases[source] = target

    def normalize_sku(self, raw_sku: str) -> str:
        """Trim, uppercase, collapse whitespace and resolve SKU aliases."""

        if not isinstance(raw_sku, str):
            raise NormalizationError("sku must be a string")
        cleaned = re.sub(r"\s+", "-", raw_sku.strip().upper())
        if not cleaned:
            raise NormalizationError("sku cannot be empty")
        resolved = self._aliases.get(cleaned, cleaned)
        if not SKU_PATTERN.match(resolved):
            raise NormalizationError(f"invalid sku format: {raw_sku!r}")
        return resolved

    def normalize_uom(self, raw_uom: str | None) -> str:
        """Map supplier unit-of-measure tokens to canonical codes."""

        token = (raw_uom or "EA").strip().upper()
        if token not in UOM_ALIASES:
            raise NormalizationError(f"unsupported unit of measure: {raw_uom!r}")
        return UOM_ALIASES[token]

    def normalize_currency(self, raw_currency: str | None) -> str:
        """Validate an ISO-4217 currency code against supported currencies."""

        code = (raw_currency or "USD").strip().upper()
        if code not in SUPPORTED_CURRENCIES:
            raise NormalizationError(f"unsupported currency: {raw_currency!r}")
        return code

    def to_grams(self, amount: int | float | str | Decimal, unit: str = "g") -> int:
        """Convert a weight measurement into integer grams using half-up rounding."""

        factor = WEIGHT_TO_GRAMS.get(unit.strip().upper())
        if factor is None:
            raise NormalizationError(f"unsupported weight unit: {unit!r}")
        try:
            dec = Decimal(str(amount).strip())
        except (InvalidOperation, ValueError) as exc:
            raise NormalizationError(f"invalid weight amount: {amount!r}") from exc
        if dec < 0:
            raise NormalizationError("weight cannot be negative")
        grams = (dec * factor).quantize(Decimal("1"), rounding=ROUND_HALF_UP)
        return int(grams)

    def convert_to_usd_cents(self, amount_cents: int, currency: str) -> int:
        """Convert minor-unit currency cents to USD cents using half-up rounding."""

        code = self.normalize_currency(currency)
        rate = SUPPORTED_CURRENCIES[code]
        converted = (Decimal(int(amount_cents)) * rate).quantize(
            Decimal("1"), rounding=ROUND_HALF_UP
        )
        return int(converted)

    def normalize_feed_record(self, raw: dict) -> FeedRow:
        """Validate and canonicalize a raw supplier feed dict into a ``FeedRow``."""

        if not isinstance(raw, dict):
            raise NormalizationError("feed record must be a mapping")
        sku = self.normalize_sku(str(raw.get("sku", "")))
        uom = self.normalize_uom(raw.get("uom") or raw.get("unit_of_measure"))
        case_pack = int(raw.get("case_pack") or 1)
        if case_pack <= 0:
            raise NormalizationError(f"case_pack must be positive for {sku}")

        raw_qty = raw.get("quantity")
        raw_ver = raw.get("version")
        if raw_qty is None or raw_ver is None:
            raise NormalizationError(f"missing quantity or version for {sku}")
        try:
            quantity = int(raw_qty)
            version = int(raw_ver)
        except (TypeError, ValueError) as exc:
            raise NormalizationError(
                f"non-integer quantity or version for {sku}"
            ) from exc
        if version < 0:
            raise NormalizationError(f"negative version for {sku}")

        effective_qty = quantity * case_pack if uom == "CASE" else quantity
        return FeedRow(sku=sku, quantity=effective_qty, version=version)

    def normalize_order_line(self, raw: dict) -> NormalizedOrderLine:
        """Validate and canonicalize a full inbound order line payload."""

        sku = self.normalize_sku(str(raw.get("sku", "")))
        uom = self.normalize_uom(raw.get("unit_of_measure"))
        currency = self.normalize_currency(raw.get("currency"))
        try:
            quantity = int(raw["quantity"])
        except (KeyError, TypeError, ValueError) as exc:
            raise NormalizationError(f"invalid order quantity for {sku}") from exc
        if quantity <= 0:
            raise NormalizationError(f"order quantity must be positive for {sku}")

        case_pack = int(raw.get("case_pack") or 1)
        if case_pack <= 0:
            raise NormalizationError("case_pack must be positive")
        unit_qty = quantity * case_pack if uom == "CASE" else quantity
        unit_cost_cents = int(raw.get("unit_cost_cents") or 0)
        if unit_cost_cents < 0:
            raise NormalizationError("unit_cost_cents cannot be negative")
        weight_grams = self.to_grams(
            raw.get("weight", 0),
            unit=str(raw.get("weight_unit", "g")),
        )
        return NormalizedOrderLine(
            sku=sku,
            quantity=unit_qty,
            unit_of_measure="EA",
            unit_cost_cents=unit_cost_cents,
            currency=currency,
            weight_grams=weight_grams,
        )
