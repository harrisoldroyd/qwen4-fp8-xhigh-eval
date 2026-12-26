"""Shard routing and worker shard assignment."""

from __future__ import annotations

import zlib


def shard_for(tenant_id: str, shard_count: int) -> int:
    """Return the stable shard index for a tenant."""

    if shard_count <= 0:
        raise ValueError("shard_count must be positive")
    return zlib.crc32(tenant_id.encode("utf-8")) % shard_count


class ShardRouter:
    """Routes tenants to shards and distributes shards across active workers."""

    def __init__(self, shard_count: int):
        if shard_count <= 0:
            raise ValueError("shard_count must be positive")
        self.shard_count = int(shard_count)

    def route(self, tenant_id: str) -> int:
        """Return the shard responsible for ``tenant_id``."""

        return shard_for(tenant_id, self.shard_count)

    def assign(self, worker_ids: list[str]) -> dict[str, list[int]]:
        """Partition all shards across ``worker_ids`` deterministically."""

        workers = sorted(set(worker_ids))
        if not workers:
            return {}
        assignments: dict[str, list[int]] = {worker_id: [] for worker_id in workers}
        for shard in range(self.shard_count):
            assignments[workers[shard % len(workers)]].append(shard)
        return assignments
