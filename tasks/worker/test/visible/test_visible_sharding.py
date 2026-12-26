"""Shard routing and balanced worker assignment."""

from worker.sharding import ShardRouter, shard_for


def test_shard_routing_is_deterministic():
    first = shard_for("acme", 4)
    second = shard_for("acme", 4)
    assert first == second
    assert 0 <= first < 4


def test_even_shard_assignment_covers_all_shards():
    router = ShardRouter(4)
    assigned = router.assign(["worker-a", "worker-b"])
    assert sorted(s for shards in assigned.values() for s in shards) == [0, 1, 2, 3]
    assert len(assigned["worker-a"]) == 2
    assert len(assigned["worker-b"]) == 2
