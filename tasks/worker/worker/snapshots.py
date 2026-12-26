"""Point-in-time inventory snapshot export and publishing."""

from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path

from . import cleanup, clock
from .config import WorkerConfig
from .errors import LeaseError
from .lease import LeaseRegistry


@dataclass(frozen=True)
class SnapshotContext:
    tenant_id: str
    holder: str
    fencing_token: int
    snapshot_id: str
    staging_path: Path
    items: dict[str, int]


class SnapshotService:
    """Builds and publishes per-tenant inventory snapshots via staging files."""

    def __init__(
        self,
        store,
        inventory,
        leases: LeaseRegistry | None = None,
        config: WorkerConfig | None = None,
    ):
        self.store = store
        self.inventory = inventory
        self.leases = leases or LeaseRegistry(store)
        self.config = config or WorkerConfig()

    def _lease_key(self, tenant_id: str) -> str:
        return f"snapshot:{tenant_id}"

    def begin_snapshot(
        self,
        tenant_id: str,
        holder: str,
        staging_dir: str | Path | None = None,
        now_dt=None,
    ) -> SnapshotContext:
        """Acquire a snapshot lease and write a staged inventory export."""

        moment = now_dt or clock.now()
        lease_key = self._lease_key(tenant_id)
        token = self.leases.acquire_fenced(
            lease_key,
            holder,
            ttl_seconds=self.config.lease_seconds,
            now_dt=moment,
        )
        if token is None:
            raise LeaseError(f"snapshot lease busy for {tenant_id}")

        items = self.inventory.snapshot_quantities(tenant_id)
        snapshot_id = f"snap-{tenant_id}-{token}"
        root = Path(staging_dir or self.config.snapshot_staging_dir) / tenant_id
        root.mkdir(parents=True, exist_ok=True)
        staging_path = root / f"{snapshot_id}.tmp"
        payload = {
            "snapshot_id": snapshot_id,
            "tenant_id": tenant_id,
            "fencing_token": token,
            "items": items,
            "captured_at": clock.timestamp(moment),
        }
        staging_path.write_text(json.dumps(payload, sort_keys=True), encoding="utf-8")
        return SnapshotContext(
            tenant_id=tenant_id,
            holder=holder,
            fencing_token=token,
            snapshot_id=snapshot_id,
            staging_path=staging_path,
            items=items,
        )

    def commit_snapshot(self, ctx: SnapshotContext, now_dt=None) -> dict:
        """Publish a staged snapshot into the store and release the lease."""

        moment = now_dt or clock.now()
        lease_key = self._lease_key(ctx.tenant_id)
        if not ctx.staging_path.is_file():
            raise LeaseError(f"staging file missing for {ctx.snapshot_id}")

        raw_payload = ctx.staging_path.read_text(encoding="utf-8")
        parsed = json.loads(raw_payload)
        items = parsed["items"]
        item_count = len(items)
        total_units = sum(int(qty) for qty in items.values())

        active_holder = self.leases.holder(lease_key, now_dt=moment)
        if active_holder is not None and active_holder != ctx.holder:
            raise LeaseError(
                f"snapshot lease for {ctx.tenant_id} is held by {active_holder}"
            )

        now_iso = clock.timestamp(moment)
        with self.store.transaction() as conn:
            current = conn.execute(
                "SELECT fencing_token FROM snapshots WHERE tenant_id = ?",
                (ctx.tenant_id,),
            ).fetchone()
            if current is not None and int(current["fencing_token"]) > ctx.fencing_token:
                raise LeaseError(
                    f"stale snapshot {ctx.snapshot_id} (token {ctx.fencing_token}) "
                    f"cannot replace token {current['fencing_token']}"
                )
            conn.execute(
                "INSERT INTO snapshots "
                "(tenant_id, snapshot_id, fencing_token, item_count, total_units, payload, updated_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?) "
                "ON CONFLICT(tenant_id) DO UPDATE SET "
                "snapshot_id = excluded.snapshot_id, "
                "fencing_token = excluded.fencing_token, "
                "item_count = excluded.item_count, "
                "total_units = excluded.total_units, "
                "payload = excluded.payload, "
                "updated_at = excluded.updated_at",
                (
                    ctx.tenant_id,
                    ctx.snapshot_id,
                    ctx.fencing_token,
                    item_count,
                    total_units,
                    raw_payload,
                    now_iso,
                ),
            )
        ctx.staging_path.unlink(missing_ok=True)
        self.leases.release(lease_key, ctx.holder, now_dt=moment)
        return {
            "tenant_id": ctx.tenant_id,
            "snapshot_id": ctx.snapshot_id,
            "fencing_token": ctx.fencing_token,
            "item_count": item_count,
            "total_units": total_units,
        }

    def publish_snapshot(
        self,
        tenant_id: str,
        holder: str,
        staging_dir: str | Path | None = None,
        now_dt=None,
    ) -> dict:
        """Build and publish a snapshot in one call."""

        ctx = self.begin_snapshot(
            tenant_id, holder, staging_dir=staging_dir, now_dt=now_dt
        )
        return self.commit_snapshot(ctx, now_dt=now_dt)

    def latest(self, tenant_id: str) -> dict | None:
        """Return the latest published snapshot metadata and items for ``tenant_id``."""

        with self.store.read() as conn:
            row = conn.execute(
                "SELECT tenant_id, snapshot_id, fencing_token, item_count, "
                "total_units, payload, updated_at "
                "FROM snapshots WHERE tenant_id = ?",
                (tenant_id,),
            ).fetchone()
        if row is None:
            return None
        record = dict(row)
        record["items"] = json.loads(record["payload"])["items"]
        return record

    def list_all(self) -> list[dict]:
        """Return summary metadata for all published snapshots."""

        with self.store.read() as conn:
            rows = conn.execute(
                "SELECT tenant_id, snapshot_id, fencing_token, item_count, "
                "total_units, updated_at FROM snapshots ORDER BY tenant_id"
            ).fetchall()
        return [dict(row) for row in rows]

    def cleanup_staging(
        self, staging_dir: str | Path | None = None, now_dt=None
    ) -> int:
        """Remove stale snapshot staging files."""

        return cleanup.cleanup_temp_files(
            staging_dir or self.config.snapshot_staging_dir,
            now_dt=now_dt,
            max_age_seconds=self.config.temp_max_age_seconds,
        )
