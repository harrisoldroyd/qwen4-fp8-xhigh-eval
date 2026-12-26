"""Deterministic Markdown, ASCII, CSV and monetary formatting utilities."""

from __future__ import annotations

import csv
import io
from decimal import Decimal


def format_cents(cents: int, currency: str = "USD") -> str:
    """Format an integer cent amount as a currency string with two decimal places."""

    sign = "-" if cents < 0 else ""
    whole = Decimal(abs(int(cents))) / Decimal(100)
    return f"{sign}{currency.upper()} {whole:.2f}"


def render_markdown_table(headers: list[str], rows: list[list[object]]) -> str:
    """Render headers and rows into a deterministic GitHub-flavored Markdown table."""

    clean_headers = [_escape_md_cell(str(col)) for col in headers]
    rendered_rows = [
        [_escape_md_cell(str(val)) for val in row] for row in rows
    ]
    lines = [
        "| " + " | ".join(clean_headers) + " |",
        "| " + " | ".join("---" for _ in clean_headers) + " |",
    ]
    for row in rendered_rows:
        padded = list(row) + [""] * max(0, len(clean_headers) - len(row))
        lines.append("| " + " | ".join(padded[: len(clean_headers)]) + " |")
    return "\n".join(lines)


def render_ascii_table(headers: list[str], rows: list[list[object]]) -> str:
    """Render headers and rows into a fixed-width ASCII table for CLI output."""

    str_headers = [str(col) for col in headers]
    str_rows = [[str(val) for val in row] for row in rows]
    widths = [len(col) for col in str_headers]
    for row in str_rows:
        for idx, val in enumerate(row[: len(widths)]):
            widths[idx] = max(widths[idx], len(val))

    border = "+-" + "-+-".join("-" * w for w in widths) + "-+"
    header_line = (
        "| "
        + " | ".join(col.ljust(widths[idx]) for idx, col in enumerate(str_headers))
        + " |"
    )
    lines = [border, header_line, border]
    for row in str_rows:
        padded = row + [""] * max(0, len(widths) - len(row))
        lines.append(
            "| "
            + " | ".join(
                padded[idx].ljust(widths[idx]) for idx in range(len(widths))
            )
            + " |"
        )
    lines.append(border)
    return "\n".join(lines)


def render_csv_text(headers: list[str], rows: list[list[object]]) -> str:
    """Serialize headers and rows to RFC-4180 CSV text with LF line endings."""

    buf = io.StringIO()
    writer = csv.writer(buf, lineterminator="\n")
    writer.writerow(headers)
    for row in rows:
        writer.writerow(row)
    return buf.getvalue()


def _escape_md_cell(value: str) -> str:
    return value.replace("|", "\\|").replace("\r\n", " ").replace("\n", " ")
