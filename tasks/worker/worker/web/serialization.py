"""Canonical JSON encoding, ETag generation and HTTP query/negotiation helpers."""

from __future__ import annotations

import hashlib
import json
from urllib.parse import parse_qsl


def parse_query_params(raw_path: str) -> tuple[str, dict[str, str]]:
    """Split a request target into its path component and normalized query dict."""

    path, _, query = raw_path.partition("?")
    params: dict[str, str] = {}
    for key, value in parse_qsl(query, keep_blank_values=False):
        params[key.strip()] = value.strip()
    return path, params


def canonical_query_string(params: dict[str, str]) -> str:
    """Return a deterministic sorted query string representation."""

    if not params:
        return ""
    return "&".join(f"{k}={params[k]}" for k in sorted(params))


def encode_json_bytes(payload: object) -> bytes:
    """Serialize a Python object into compact canonical UTF-8 JSON bytes."""

    return json.dumps(payload, sort_keys=True, separators=(",", ":")).encode("utf-8")


def compute_etag(body: bytes) -> str:
    """Compute a strong quoted SHA-256 ETag header value for response bytes."""

    digest = hashlib.sha256(body).hexdigest()[:24]
    return f'"{digest}"'


def etag_matches(if_none_match: str | None, etag: str) -> bool:
    """Return True if an ``If-None-Match`` header matches ``etag``."""

    if not if_none_match:
        return False
    raw = if_none_match.strip()
    if raw == "*":
        return True
    target = etag.strip()
    for candidate in raw.split(","):
        token = candidate.strip()
        if token.startswith("W/"):
            token = token[2:].strip()
        if token == target:
            return True
    return False


def negotiate_metrics_format(
    params: dict[str, str], headers: dict[str, str]
) -> str:
    """Select 'prometheus' or 'json' for ``/api/metrics`` requests."""

    explicit = (params.get("format") or "").strip().lower()
    if explicit in {"prometheus", "text", "prom"}:
        return "prometheus"
    if explicit == "json":
        return "json"
    accept = headers.get("accept", "").lower()
    if "text/plain" in accept or "openmetrics" in accept:
        return "prometheus"
    return "json"


def parse_positive_int(
    params: dict[str, str], key: str, default: int, *, maximum: int = 1000
) -> int:
    """Parse a bounded positive integer query parameter with a safe fallback."""

    raw = params.get(key)
    if raw is None:
        return default
    try:
        parsed = int(raw)
    except ValueError:
        return default
    return max(1, min(parsed, maximum))
