"""Supplier batch drop manifest parsing and package verification."""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path

from ..errors import CollectorError
from .checksum import file_sha256


@dataclass(frozen=True)
class DropManifest:
    supplier_id: str
    batch_id: str
    filename: str
    expected_sha256: str | None = None
    expected_rows: int | None = None
    currency: str = "USD"
    metadata: dict[str, str] = field(default_factory=dict)


def parse_manifest_text(raw_text: str, format_kind: str = "json") -> DropManifest:
    """Parse a supplier drop manifest from JSON or key=value text."""

    stripped = raw_text.lstrip("\ufeff").strip()
    if not stripped:
        raise CollectorError("drop manifest is empty")
    if format_kind == "json" or stripped.startswith("{"):
        try:
            payload = json.loads(stripped)
        except json.JSONDecodeError as exc:
            raise CollectorError(f"invalid JSON drop manifest: {exc}") from exc
        if not isinstance(payload, dict):
            raise CollectorError("drop manifest JSON must be an object")
        return _from_mapping(payload)
    return _parse_kv_manifest(stripped)


def parse_manifest_file(path: str | Path) -> DropManifest:
    """Load and parse a drop manifest sidecar file."""

    target = Path(path)
    if not target.is_file():
        raise CollectorError(f"drop manifest does not exist: {target}")
    raw = target.read_text(encoding="utf-8-sig")
    fmt = "json" if target.suffix.lower() == ".json" else "kv"
    return parse_manifest_text(raw, format_kind=fmt)


def validate_drop_package(
    csv_path: str | Path,
    manifest: DropManifest,
    actual_rows: int | None = None,
) -> dict:
    """Verify a supplier CSV drop file against its sidecar manifest."""

    target = Path(csv_path)
    if not target.is_file():
        raise CollectorError(f"drop file missing: {target}")
    if manifest.filename and target.name != manifest.filename:
        raise CollectorError(
            f"manifest expects filename {manifest.filename!r}, got {target.name!r}"
        )
    digest = file_sha256(target)
    if manifest.expected_sha256:
        if digest.lower() != manifest.expected_sha256.lower():
            raise CollectorError(
                f"checksum mismatch for {target.name}: "
                f"expected {manifest.expected_sha256}, got {digest}"
            )
    if (
        manifest.expected_rows is not None
        and actual_rows is not None
        and int(actual_rows) != int(manifest.expected_rows)
    ):
        raise CollectorError(
            f"row count mismatch for {target.name}: "
            f"expected {manifest.expected_rows}, got {actual_rows}"
        )
    return {
        "supplier_id": manifest.supplier_id,
        "batch_id": manifest.batch_id,
        "filename": target.name,
        "sha256": digest,
        "verified": True,
    }


def build_manifest_payload(
    *,
    supplier_id: str,
    batch_id: str,
    csv_path: str | Path,
    row_count: int,
    currency: str = "USD",
) -> dict:
    """Construct a JSON-serializable sidecar manifest for an exported drop."""

    target = Path(csv_path)
    return {
        "supplier_id": supplier_id,
        "batch_id": batch_id,
        "filename": target.name,
        "expected_sha256": file_sha256(target),
        "expected_rows": int(row_count),
        "currency": currency.upper(),
    }


def _from_mapping(data: dict) -> DropManifest:
    supplier_id = str(data.get("supplier_id") or "").strip()
    batch_id = str(data.get("batch_id") or "").strip()
    filename = str(data.get("filename") or "").strip()
    if not supplier_id or not batch_id or not filename:
        raise CollectorError(
            "drop manifest requires supplier_id, batch_id and filename"
        )
    expected_rows = data.get("expected_rows")
    parsed_rows: int | None = None
    if expected_rows is not None and str(expected_rows).strip() != "":
        try:
            parsed_rows = int(expected_rows)
        except (TypeError, ValueError) as exc:
            raise CollectorError("invalid expected_rows in drop manifest") from exc
        if parsed_rows < 0:
            raise CollectorError("expected_rows must be non-negative")
    expected_sha = data.get("expected_sha256")
    sha_clean = str(expected_sha).strip().lower() if expected_sha else None
    currency = str(data.get("currency") or "USD").strip().upper()
    known = {
        "supplier_id",
        "batch_id",
        "filename",
        "expected_sha256",
        "expected_rows",
        "currency",
    }
    metadata = {
        str(k): str(v) for k, v in data.items() if k not in known and v is not None
    }
    return DropManifest(
        supplier_id=supplier_id,
        batch_id=batch_id,
        filename=filename,
        expected_sha256=sha_clean,
        expected_rows=parsed_rows,
        currency=currency,
        metadata=metadata,
    )


def _parse_kv_manifest(text: str) -> DropManifest:
    mapping: dict[str, str] = {}
    for line_no, raw_line in enumerate(text.splitlines(), start=1):
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        if "=" not in line:
            raise CollectorError(f"manifest line {line_no}: expected key=value")
        key, _, value = line.partition("=")
        mapping[key.strip()] = value.strip()
    return _from_mapping(mapping)
