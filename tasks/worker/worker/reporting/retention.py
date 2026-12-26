"""Exported report archive metadata catalog and retention enforcement."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import timedelta

from .. import clock
from ..collectors.checksum import bytes_sha256
from ..config import WorkerConfig


@dataclass(frozen=True)
class ReportArchiveEntry:
    archive_id: int
    tenant_id: str
    report_type: str
    format: str
    checksum: str
    row_count: int
    created_at: str
    expires_at: str


class ReportRetentionCatalog:
    """Tracks generated reports in SQLite and enforces retention windows."""

    def __init__(self, store, config: WorkerConfig | None = None):
        self.store = store
        self.config = config or WorkerConfig()

    def record_export(
        self,
        tenant_id: str,
        report_type: str,
        export_format: str,
        content: str | bytes,
        row_count: int,
        *,
        retention_days: int | None = None,
        now_dt=None,
    ) -> ReportArchiveEntry:
        """Register an exported report artifact with its SHA-256 digest and expiry."""

        moment = now_dt or clock.now()
        days = (
            self.config.report_retention_days
            if retention_days is None
            else max(1, int(retention_days))
        )
        raw = content.encode("utf-8") if isinstance(content, str) else content
        digest = bytes_sha256(raw)
        created_iso = clock.timestamp(moment)
        expires_iso = clock.timestamp(moment + timedelta(days=days))
        with self.store.transaction() as conn:
            cursor = conn.execute(
                "INSERT INTO report_archives "
                "(tenant_id, report_type, format, checksum, row_count, "
                " created_at, expires_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?)",
                (
                    tenant_id,
                    report_type,
                    export_format.lower(),
                    digest,
                    int(row_count),
                    created_iso,
                    expires_iso,
                ),
            )
            archive_id = int(cursor.lastrowid)
        return ReportArchiveEntry(
            archive_id=archive_id,
            tenant_id=tenant_id,
            report_type=report_type,
            format=export_format.lower(),
            checksum=digest,
            row_count=int(row_count),
            created_at=created_iso,
            expires_at=expires_iso,
        )

    def list_archives(
        self,
        tenant_id: str | None = None,
        *,
        report_type: str | None = None,
    ) -> list[ReportArchiveEntry]:
        """List archived report entries optionally filtered by tenant and type."""

        clauses: list[str] = []
        params: list = []
        if tenant_id is not None:
            clauses.append("tenant_id = ?")
            params.append(tenant_id)
        if report_type is not None:
            clauses.append("report_type = ?")
            params.append(report_type)
        where = f"WHERE {' AND '.join(clauses)} " if clauses else ""
        with self.store.read() as conn:
            rows = conn.execute(
                f"SELECT * FROM report_archives {where}ORDER BY id",
                tuple(params),
            ).fetchall()
        return [self._to_entry(row) for row in rows]

    def purge_expired(self, now_dt=None) -> int:
        """Delete archive catalog rows whose retention window has elapsed."""

        moment = now_dt or clock.now()
        now_iso = clock.timestamp(moment)
        with self.store.transaction() as conn:
            deleted = conn.execute(
                "DELETE FROM report_archives WHERE expires_at <= ?",
                (now_iso,),
            )
        return deleted.rowcount

    def _to_entry(self, row) -> ReportArchiveEntry:
        return ReportArchiveEntry(
            archive_id=int(row["id"]),
            tenant_id=row["tenant_id"],
            report_type=row["report_type"],
            format=row["format"],
            checksum=row["checksum"],
            row_count=int(row["row_count"]),
            created_at=row["created_at"],
            expires_at=row["expires_at"],
        )
