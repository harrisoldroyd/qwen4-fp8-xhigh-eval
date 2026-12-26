"""PEP 3333 WSGI adapter exposing AdminApp and DashboardApp under one interface."""

from __future__ import annotations

import json
from http import HTTPStatus
from typing import Callable, Iterable

from .dashboard import DashboardApp


def _status_line(code: int) -> str:
    try:
        phrase = HTTPStatus(code).phrase
    except ValueError:
        phrase = "OK"
    return f"{code} {phrase}"


def _extract_headers(environ: dict) -> dict[str, str]:
    headers: dict[str, str] = {}
    for key, value in environ.items():
        if key.startswith("HTTP_"):
            name = key[5:].replace("_", "-").lower()
            headers[name] = str(value)
    if "CONTENT_TYPE" in environ:
        headers["content-type"] = str(environ["CONTENT_TYPE"])
    return headers


def build_wsgi_app(
    dashboard: DashboardApp,
    admin_app=None,
) -> Callable[[dict, Callable], Iterable[bytes]]:
    """Wrap ``DashboardApp`` (and optional ``AdminApp``) in a PEP 3333 WSGI callable."""

    def wsgi_callable(environ: dict, start_response: Callable) -> list[bytes]:
        method = str(environ.get("REQUEST_METHOD", "GET")).upper()
        path = str(environ.get("PATH_INFO", "/") or "/")
        query = str(environ.get("QUERY_STRING", "") or "")
        raw_path = f"{path}?{query}" if query else path
        headers = _extract_headers(environ)

        if admin_app is not None and path.startswith("/admin/"):
            status, payload = admin_app.handle(method, raw_path, headers)
            body = json.dumps(payload, sort_keys=True).encode("utf-8")
            response_headers = [
                ("Content-Type", "application/json"),
                ("Content-Length", str(len(body))),
            ]
            start_response(_status_line(status), response_headers)
            return [body]

        resp = dashboard.handle(method, raw_path, headers)
        response_headers = [("Content-Type", resp.content_type)]
        for key, value in sorted(resp.headers.items()):
            response_headers.append((key, value))
        response_headers.append(("Content-Length", str(len(resp.body))))
        start_response(_status_line(resp.status_code), response_headers)
        return [resp.body] if resp.body else []

    return wsgi_callable
