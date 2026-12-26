"""Shared helpers for the fulfilment worker test suite."""

from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

from worker import clock, queue
from worker.allocation import AllocationService
from worker.config import WorkerConfig
from worker.db import Store
from worker.feed import FeedRow, write_feed as _write_feed
from worker.idempotency import IdempotencyStore
from worker.inventory import InventoryService
from worker.lease import LeaseRegistry
from worker.snapshots import SnapshotService
from worker.webhooks import WebhookDispatcher


def make_store(path) -> Store:
    store = Store(path)
    store.initialize()
    return store


def seed_inventory(
    store: Store,
    tenant_id: str = "t1",
    sku: str = "SKU-1",
    quantity: int = 10,
    version: int = 1,
) -> None:
    with store.transaction() as conn:
        conn.execute(
            "INSERT INTO inventory (tenant_id, sku, quantity, version, updated_at) "
            "VALUES (?, ?, ?, ?, ?) "
            "ON CONFLICT(tenant_id, sku) DO UPDATE SET "
            "quantity = excluded.quantity, version = excluded.version, "
            "updated_at = excluded.updated_at",
            (tenant_id, sku, quantity, version, clock.timestamp()),
        )


def build_services(store: Store, config: WorkerConfig | None = None, transport=None):
    config = config or WorkerConfig()
    inventory = InventoryService(store, config)
    idempotency = IdempotencyStore(store)
    leases = LeaseRegistry(store)
    webhooks = WebhookDispatcher(store, config, transport=transport)
    allocator = AllocationService(store, inventory, idempotency, webhooks=webhooks)
    snapshots = SnapshotService(store, inventory, leases, config)
    return SimpleNamespace(
        store=store,
        config=config,
        inventory=inventory,
        idempotency=idempotency,
        leases=leases,
        webhooks=webhooks,
        allocator=allocator,
        snapshots=snapshots,
    )


def enqueue_message(
    store: Store,
    message_id: str,
    *,
    tenant_id: str = "t1",
    kind: str = "allocation",
    payload=None,
    shard: int = 0,
    sequence: int = 0,
    now_dt=None,
    available_at: str | None = None,
) -> None:
    if payload is None:
        payload = {"tenant_id": tenant_id}
    with store.transaction() as conn:
        queue.enqueue(
            conn,
            message_id=message_id,
            tenant_id=tenant_id,
            kind=kind,
            payload=json.dumps(payload),
            now_dt=now_dt,
            available_at=available_at,
            shard=shard,
            sequence=sequence,
        )


def allocation_rows(
    store: Store,
    tenant_id: str = "t1",
    order_id: str | None = None,
    status: str | None = None,
) -> list[dict]:
    sql = "SELECT * FROM allocations WHERE tenant_id = ?"
    params: list = [tenant_id]
    if order_id is not None:
        sql += " AND order_id = ?"
        params.append(order_id)
    if status is not None:
        sql += " AND status = ?"
        params.append(status)
    sql += " ORDER BY id"
    with store.read() as conn:
        return [dict(row) for row in conn.execute(sql, params).fetchall()]


def count_allocations(
    store: Store,
    tenant_id: str = "t1",
    order_id: str | None = None,
    status: str | None = None,
) -> int:
    return len(allocation_rows(store, tenant_id, order_id, status))


def pending_dead_letters(store: Store) -> int:
    with store.read() as conn:
        return int(
            conn.execute(
                "SELECT COUNT(*) FROM dead_letters WHERE redriven = 0"
            ).fetchone()[0]
        )


def journal_rows(store: Store, message_id: str | None = None) -> list[dict]:
    sql = "SELECT * FROM journal"
    params: list = []
    if message_id is not None:
        sql += " WHERE message_id = ?"
        params.append(message_id)
    with store.read() as conn:
        return [dict(row) for row in conn.execute(sql, params).fetchall()]


def write_feed(path, rows) -> "object":
    """Write ``(sku, quantity, version)`` rows to a CSV feed."""

    feed_rows = [
        FeedRow(sku=sku, quantity=quantity, version=version)
        for sku, quantity, version in rows
    ]
    return _write_feed(path, feed_rows)


def utc_moment(seconds_ago: float = 0.0) -> datetime:
    return datetime.now(timezone.utc) - timedelta(seconds=seconds_ago)
