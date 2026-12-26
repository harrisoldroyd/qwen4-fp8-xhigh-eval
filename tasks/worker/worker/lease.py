"""Single-runner leases with monotonic fencing tokens."""

from __future__ import annotations

from datetime import timedelta

from . import clock


class LeaseRegistry:
    def __init__(self, store):
        self.store = store

    def acquire_fenced(
        self,
        tenant_id: str,
        holder: str,
        ttl_seconds: int = 60,
        now_dt=None,
    ) -> int | None:
        """Acquire or renew the lease for ``tenant_id`` and return its fencing token.

        Returns ``None`` if another holder owns a non-expired lease.
        """

        moment = now_dt or clock.now()
        now_iso = clock.timestamp(moment)
        expires_at = clock.timestamp(moment + timedelta(seconds=ttl_seconds))
        with self.store.transaction() as conn:
            current = conn.execute(
                "SELECT holder, fencing_token, expires_at "
                "FROM leases WHERE tenant_id = ?",
                (tenant_id,),
            ).fetchone()
            if (
                current is not None
                and current["holder"] is not None
                and current["expires_at"] is not None
            ):
                active = clock.parse(current["expires_at"]) > moment
                if active and current["holder"] != holder:
                    return None
                if active and current["holder"] == holder:
                    token = int(current["fencing_token"])
                    conn.execute(
                        "UPDATE leases SET expires_at = ?, updated_at = ? "
                        "WHERE tenant_id = ?",
                        (expires_at, now_iso, tenant_id),
                    )
                    return token
            next_token = (int(current["fencing_token"]) if current is not None else 0) + 1
            conn.execute(
                "INSERT INTO leases (tenant_id, holder, fencing_token, expires_at, updated_at) "
                "VALUES (?, ?, ?, ?, ?) "
                "ON CONFLICT(tenant_id) DO UPDATE SET "
                "holder = excluded.holder, "
                "fencing_token = excluded.fencing_token, "
                "expires_at = excluded.expires_at, "
                "updated_at = excluded.updated_at",
                (tenant_id, holder, next_token, expires_at, now_iso),
            )
            return next_token

    def acquire(
        self,
        tenant_id: str,
        holder: str,
        ttl_seconds: int = 60,
        now_dt=None,
    ) -> bool:
        """Acquire or renew the lease for ``tenant_id``."""

        return (
            self.acquire_fenced(
                tenant_id, holder, ttl_seconds=ttl_seconds, now_dt=now_dt
            )
            is not None
        )

    def release(self, tenant_id: str, holder: str, now_dt=None) -> bool:
        """Release the lease if ``holder`` currently owns it."""

        moment = now_dt or clock.now()
        with self.store.transaction() as conn:
            updated = conn.execute(
                "UPDATE leases SET holder = NULL, expires_at = NULL, updated_at = ? "
                "WHERE tenant_id = ? AND holder = ?",
                (clock.timestamp(moment), tenant_id, holder),
            )
            return updated.rowcount == 1

    def holder(self, tenant_id: str, now_dt=None) -> str | None:
        """Return the active lease holder for ``tenant_id``, or ``None``."""

        moment = now_dt or clock.now()
        with self.store.read() as conn:
            row = conn.execute(
                "SELECT holder, expires_at FROM leases WHERE tenant_id = ?",
                (tenant_id,),
            ).fetchone()
        if row is None or row["holder"] is None or row["expires_at"] is None:
            return None
        if clock.parse(row["expires_at"]) <= moment:
            return None
        return row["holder"]

    def current_token(self, tenant_id: str) -> int:
        """Return the highest fencing token issued for ``tenant_id``."""

        with self.store.read() as conn:
            row = conn.execute(
                "SELECT fencing_token FROM leases WHERE tenant_id = ?",
                (tenant_id,),
            ).fetchone()
        return int(row["fencing_token"]) if row is not None else 0

    def list_active(self, now_dt=None) -> list[dict]:
        """Return all currently active leases."""

        moment = now_dt or clock.now()
        with self.store.read() as conn:
            rows = conn.execute(
                "SELECT tenant_id, holder, fencing_token, expires_at, updated_at "
                "FROM leases WHERE holder IS NOT NULL AND expires_at IS NOT NULL "
                "ORDER BY tenant_id"
            ).fetchall()
        active: list[dict] = []
        for row in rows:
            if clock.parse(row["expires_at"]) > moment:
                active.append(dict(row))
        return active
