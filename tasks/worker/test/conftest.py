"""Shared pytest fixtures for the fulfilment worker test suite."""

from __future__ import annotations

import pytest

from test.support import make_store
from worker.config import WorkerConfig


@pytest.fixture
def store(tmp_path):
    return make_store(tmp_path / "worker.sqlite3")


@pytest.fixture
def config():
    return WorkerConfig(
        max_attempts=3,
        base_delay_seconds=0.0,
        max_delay_seconds=0.0,
        jitter_seconds=0.0,
        lease_seconds=60,
        expiry_ttl_seconds=3600,
        sweep_batch_size=25,
        dlq_retention_seconds=0,
        max_dlq_redrives=2,
        rate_limit_per_second=10.0,
        rate_limit_burst=5,
        temp_max_age_seconds=3600,
        shard_count=4,
        admin_token="test-token",
        webhook_max_attempts=3,
        circuit_failure_threshold=3,
        circuit_recovery_seconds=30.0,
        circuit_half_open_max_probes=1,
    )
