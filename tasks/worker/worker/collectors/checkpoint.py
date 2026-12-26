"""Durable cursor and conditional-HTTP checkpoint persistence for collectors."""

from __future__ import annotations

from dataclasses import dataclass

from .. import clock


@dataclass(frozen=True)
class CheckpointRecord:
    tenant_id: str
    source_id: str
    cursor: str | None
    etag: str | None
    last_modified: str | None
    items_seen: int
    updated_at: str


class CheckpointStore:
    """Stores per-(tenant, source) feed pagination cursors and HTTP cache validators."""

    def __init__(self, store):
        self.store = store

    def load(self, tenant_id: str, source_id: str) -> CheckpointRecord | None:
        """Load the latest checkpoint for a tenant feed source."""

        with self.store.read() as conn:
            row = conn.execute(
                "SELECT tenant_id, source_id, cursor, etag, last_modified, "
                "items_seen, updated_at "
                "FROM collector_checkpoints "
                "WHERE tenant_id = ? AND source_id = ?",
                (tenant_id, source_id),
            ).fetchone()
        if row is None:
            return None
        return self._to_record(row)

    def save(
        self,
        tenant_id: str,
        source_id: str,
        *,
        cursor: str | None = None,
        etag: str | None = None,
        last_modified: str | None = None,
        items_delta: int = 0,
        now_dt=None,
    ) -> CheckpointRecord:
        """Persist a checkpoint update inside a transaction."""

        if items_delta < 0:
            raise ValueError("items_delta must be non-negative")
        moment = now_dt or clock.now()
        now_iso = clock.timestamp(moment)
        with self.store.transaction() as conn:
            existing = conn.execute(
                "SELECT items_seen FROM collector_checkpoints "
                "WHERE tenant_id = ? AND source_id = ?",
                (tenant_id, source_id),
            ).fetchone()
            total_items = (
                int(existing["items_seen"]) if existing is not None else 0
            ) + int(items_delta)
            conn.execute(
                "INSERT INTO collector_checkpoints "
                "(tenant_id, source_id, cursor, etag, last_modified, items_seen, updated_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?) "
                "ON CONFLICT(tenant_id, source_id) DO UPDATE SET "
                "cursor = excluded.cursor, "
                "etag = excluded.etag, "
                "last_modified = excluded.last_modified, "
                "items_seen = excluded.items_seen, "
                "updated_at = excluded.updated_at",
                (
                    tenant_id,
                    source_id,
                    cursor,
                    etag,
                    last_modified,
                    total_items,
                    now_iso,
                ),
            )
        return CheckpointRecord(
            tenant_id=tenant_id,
            source_id=source_id,
            cursor=cursor,
            etag=etag,
            last_modified=last_modified,
            items_seen=total_items,
            updated_at=now_iso,
        )

    def reset_cursor(self, tenant_id: str, source_id: str, now_dt=None) -> bool:
        """Clear the cursor and ETag while preserving historical item totals."""

        moment = now_dt or clock.now()
        now_iso = clock.timestamp(moment)
        with self.store.transaction() as conn:
            updated = conn.execute(
                "UPDATE collector_checkpoints "
                "SET cursor = NULL, etag = NULL, last_modified = NULL, updated_at = ? "
                "WHERE tenant_id = ? AND source_id = ?",
                (now_iso, tenant_id, source_id),
            )
        return updated.rowcount == 1

    def delete(self, tenant_id: str, source_id: str) -> bool:
        """Delete a checkpoint row completely."""

        with self.store.transaction() as conn:
            deleted = conn.execute(
                "DELETE FROM collector_checkpoints "
                "WHERE tenant_id = ? AND source_id = ?",
                (tenant_id, source_id),
            )
        return deleted.rowcount == 1

    def list_for_tenant(self, tenant_id: str) -> list[CheckpointRecord]:
        """Return all checkpoints registered for ``tenant_id``."""

        with self.store.read() as conn:
            rows = conn.execute(
                "SELECT tenant_id, source_id, cursor, etag, last_modified, "
                "items_seen, updated_at "
                "FROM collector_checkpoints "
                "WHERE tenant_id = ? ORDER BY source_id",
                (tenant_id,),
            ).fetchall()
        return [self._to_record(row) for row in rows]

    def list_all(self) -> list[CheckpointRecord]:
        """Return every checkpoint across all tenants."""

        with self.store.read() as conn:
            rows = conn.execute(
                "SELECT tenant_id, source_id, cursor, etag, last_modified, "
                "items_seen, updated_at "
                "FROM collector_checkpoints ORDER BY tenant_id, source_id"
            ).fetchall()
        return [self._to_record(row) for row in rows]

    def _to_record(self, row) -> CheckpointRecord:
        return CheckpointRecord(
            tenant_id=row["tenant_id"],
            source_id=row["source_id"],
            cursor=row["cursor"],
            etag=row["etag"],
            last_modified=row["last_modified"],
            items_seen=int(row["items_seen"]),
            updated_at=row["updated_at"],
        )
