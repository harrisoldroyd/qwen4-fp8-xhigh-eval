"""Runtime topology snapshot builder mapping tenants, shards, leases and warehouses."""

from __future__ import annotations

from .. import clock, queue
from ..collectors.checkpoint import CheckpointStore
from ..config import WorkerConfig
from ..lease import LeaseRegistry
from ..processors.routing_rules import RoutingRuleEngine
from ..sharding import ShardRouter


class TopologySnapshotBuilder:
    """Constructs a structured view of tenants, shard placement, leases and warehouses."""

    def __init__(
        self,
        store,
        *,
        config: WorkerConfig | None = None,
        router: RoutingRuleEngine | None = None,
    ):
        self.store = store
        self.config = config or WorkerConfig()
        self.shard_router = ShardRouter(self.config.shard_count)
        self.leases = LeaseRegistry(store)
        self.checkpoints = CheckpointStore(store)
        self.routing_engine = router or RoutingRuleEngine()

    def discover_tenants(self) -> list[str]:
        """Collect distinct tenant identifiers observed across core store tables."""

        tenants: set[str] = set()
        with self.store.read() as conn:
            for table in (
                "inventory",
                "messages",
                "feed_staleness",
                "collector_checkpoints",
                "enriched_orders",
            ):
                rows = conn.execute(
                    f"SELECT DISTINCT tenant_id FROM {table}"
                ).fetchall()
                for row in rows:
                    if row["tenant_id"]:
                        tenants.add(str(row["tenant_id"]))
        return sorted(tenants)

    def build(
        self,
        *,
        tenant_id: str | None = None,
        worker_ids: list[str] | None = None,
        now_dt=None,
    ) -> dict:
        """Build the JSON topology snapshot for ``/api/topology``."""

        moment = now_dt or clock.now()
        tenants = [tenant_id] if tenant_id is not None else self.discover_tenants()
        tenant_shards = [
            {
                "tenant_id": tid,
                "shard": self.shard_router.route(tid),
            }
            for tid in tenants
        ]
        active_workers = worker_ids or ["worker-1", "worker-2"]
        assignments = self.shard_router.assign(active_workers)
        leases = self.leases.list_active(now_dt=moment)
        if tenant_id is not None:
            leases = [
                entry
                for entry in leases
                if entry["tenant_id"] == tenant_id
                or entry["tenant_id"].startswith(f"snapshot:{tenant_id}")
            ]
        checkpoints = (
            self.checkpoints.list_for_tenant(tenant_id)
            if tenant_id is not None
            else self.checkpoints.list_all()
        )
        warehouses = [
            {
                "zone": wh.zone,
                "region": wh.region,
                "supports_hazmat": wh.supports_hazmat,
                "supports_cold_chain": wh.supports_cold_chain,
                "max_parcel_grams": wh.max_parcel_grams,
                "priority": wh.priority,
            }
            for wh in self.routing_engine.list_warehouses()
        ]
        return {
            "generated_at": clock.timestamp(moment),
            "shard_count": self.config.shard_count,
            "worker_assignments": assignments,
            "tenants": tenant_shards,
            "active_leases": leases,
            "collectors": [
                {
                    "tenant_id": cp.tenant_id,
                    "source_id": cp.source_id,
                    "cursor": cp.cursor,
                    "items_seen": cp.items_seen,
                    "updated_at": cp.updated_at,
                }
                for cp in checkpoints
            ],
            "warehouses": warehouses,
            "queue_counts": queue.status_counts(self.store),
        }
