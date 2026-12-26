"""Supplier CSV feed parsing and serialisation."""

from __future__ import annotations

import csv
from dataclasses import dataclass
from pathlib import Path

from .errors import FeedError

REQUIRED_COLUMNS = ("sku", "quantity", "version")


@dataclass(frozen=True)
class FeedRow:
    sku: str
    quantity: int
    version: int


def load_feed(path: str | Path) -> list[FeedRow]:
    """Parse a supplier CSV file into validated feed rows.

    Required columns are ``sku``, ``quantity`` and ``version``. Additional
    supplier metadata columns are ignored for forward compatibility, and a
    zero quantity represents an out-of-stock SKU.
    """

    rows: list[FeedRow] = []
    with open(path, newline="", encoding="utf-8") as handle:
        reader = csv.DictReader(handle)
        fieldnames = set(reader.fieldnames or ())
        missing = [column for column in REQUIRED_COLUMNS if column not in fieldnames]
        if missing:
            raise FeedError(f"feed is missing columns: {', '.join(missing)}")
        for line_number, raw in enumerate(reader, start=2):
            sku = (raw.get("sku") or "").strip()
            if not sku:
                raise FeedError(f"line {line_number}: missing sku")
            try:
                quantity = int(raw["quantity"])
                version = int(raw["version"])
            except (TypeError, ValueError) as exc:
                raise FeedError(f"line {line_number}: invalid number for {sku}") from exc
            rows.append(FeedRow(sku=sku, quantity=quantity, version=version))
    return rows


def write_feed(path: str | Path, rows: list[FeedRow]) -> Path:
    """Write a supplier CSV feed file."""

    destination = Path(path)
    destination.parent.mkdir(parents=True, exist_ok=True)
    with open(destination, "w", newline="", encoding="utf-8") as handle:
        writer = csv.writer(handle)
        writer.writerow(REQUIRED_COLUMNS)
        for row in rows:
            writer.writerow([row.sku, row.quantity, row.version])
    return destination
