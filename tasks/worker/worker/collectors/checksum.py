"""Streaming SHA-256 checksums and file-drop deduplication ledger."""

from __future__ import annotations

import hashlib
from dataclasses import dataclass
from datetime import timedelta
from pathlib import Path

from .. import clock

CHUNK_SIZE = 65536


@dataclass(frozen=True)
class IngestedFileRecord:
    tenant_id: str
    checksum: str
    filename: str
    row_count: int
    ingested_at: str


def bytes_sha256(data: bytes) -> str:
    """Return the lowercase hexadecimal SHA-256 digest of ``data``."""

    return hashlib.sha256(data).hexdigest()


def file_sha256(path: str | Path) -> str:
    """Stream a file in fixed-size chunks and return its SHA-256 hex digest."""

    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        while True:
            chunk = handle.read(CHUNK_SIZE)
            if not chunk:
                break
            digest.update(chunk)
    return digest.hexdigest()


class ChecksumLedger:
    """Tracks ingested supplier drop files by content hash per tenant."""

    def __init__(self, store):
        self.store = store

    def is_ingested(self, tenant_id: str, checksum: str) -> bool:
        """Return True if ``checksum`` was already ingested for ``tenant_id``."""

        with self.store.read() as conn:
            row = conn.execute(
                "SELECT 1 FROM ingested_files "
                "WHERE tenant_id = ? AND checksum = ?",
                (tenant_id, checksum),
            ).fetchone()
        return row is not None

    def record_ingested(
        self,
        tenant_id: str,
        checksum: str,
        filename: str,
        row_count: int,
        now_dt=None,
    ) -> IngestedFileRecord:
        """Record a successfully processed file checksum."""

        moment = now_dt or clock.now()
        now_iso = clock.timestamp(moment)
        with self.store.transaction() as conn:
            conn.execute(
                "INSERT INTO ingested_files "
                "(tenant_id, checksum, filename, row_count, ingested_at) "
                "VALUES (?, ?, ?, ?, ?) "
                "ON CONFLICT(tenant_id, checksum) DO UPDATE SET "
                "filename = excluded.filename, "
                "row_count = excluded.row_count, "
                "ingested_at = excluded.ingested_at",
                (tenant_id, checksum, filename, int(row_count), now_iso),
            )
        return IngestedFileRecord(
            tenant_id=tenant_id,
            checksum=checksum,
            filename=filename,
            row_count=int(row_count),
            ingested_at=now_iso,
        )

    def get(self, tenant_id: str, checksum: str) -> IngestedFileRecord | None:
        """Return the ledger entry for ``(tenant_id, checksum)`` if present."""

        with self.store.read() as conn:
            row = conn.execute(
                "SELECT tenant_id, checksum, filename, row_count, ingested_at "
                "FROM ingested_files WHERE tenant_id = ? AND checksum = ?",
                (tenant_id, checksum),
            ).fetchone()
        if row is None:
            return None
        return self._to_record(row)

    def list_for_tenant(self, tenant_id: str) -> list[IngestedFileRecord]:
        """List all ingested files recorded for ``tenant_id``."""

        with self.store.read() as conn:
            rows = conn.execute(
                "SELECT tenant_id, checksum, filename, row_count, ingested_at "
                "FROM ingested_files WHERE tenant_id = ? ORDER BY ingested_at, filename",
                (tenant_id,),
            ).fetchall()
        return [self._to_record(row) for row in rows]

    def count_for_tenant(self, tenant_id: str) -> int:
        """Return the number of distinct ingested files for ``tenant_id``."""

        with self.store.read() as conn:
            row = conn.execute(
                "SELECT COUNT(*) AS total FROM ingested_files WHERE tenant_id = ?",
                (tenant_id,),
            ).fetchone()
        return int(row["total"])

    def purge_older_than(
        self, tenant_id: str, older_than_seconds: int, now_dt=None
    ) -> int:
        """Remove historical file checksum entries older than ``older_than_seconds``."""

        moment = now_dt or clock.now()
        cutoff = clock.timestamp(moment - timedelta(seconds=older_than_seconds))
        with self.store.transaction() as conn:
            deleted = conn.execute(
                "DELETE FROM ingested_files "
                "WHERE tenant_id = ? AND ingested_at <= ?",
                (tenant_id, cutoff),
            )
        return deleted.rowcount

    def _to_record(self, row) -> IngestedFileRecord:
        return IngestedFileRecord(
            tenant_id=row["tenant_id"],
            checksum=row["checksum"],
            filename=row["filename"],
            row_count=int(row["row_count"]),
            ingested_at=row["ingested_at"],
        )
