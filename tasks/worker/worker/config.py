"""Worker configuration."""

from dataclasses import dataclass


@dataclass(frozen=True)
class WorkerConfig:
    max_attempts: int = 3
    base_delay_seconds: float = 0.5
    max_delay_seconds: float = 30.0
    jitter_seconds: float = 0.05
    lease_seconds: int = 60
    expiry_ttl_seconds: int = 24 * 60 * 60
    sweep_batch_size: int = 25
    dlq_retention_seconds: int = 60 * 60
    max_dlq_redrives: int = 2
    rate_limit_per_second: float = 5.0
    rate_limit_burst: int = 10
    temp_max_age_seconds: int = 60 * 60
    dedupe_window_seconds: int = 60 * 60
    shard_count: int = 4
    admin_token: str = "local-dev-token"
    webhook_max_attempts: int = 4
    webhook_signing_secret: str = "local-webhook-secret"
    circuit_failure_threshold: int = 3
    circuit_recovery_seconds: float = 30.0
    circuit_half_open_max_probes: int = 1
    snapshot_staging_dir: str = ".staging"
    collector_batch_size: int = 50
    collector_batch_max_age_seconds: float = 5.0
    staleness_warning_seconds: int = 900
    staleness_critical_seconds: int = 3600
    alert_cooldown_seconds: int = 300
    metrics_ring_capacity: int = 1024
    metrics_window_seconds: int = 300
    dashboard_cache_ttl_seconds: int = 30
    report_retention_days: int = 30
