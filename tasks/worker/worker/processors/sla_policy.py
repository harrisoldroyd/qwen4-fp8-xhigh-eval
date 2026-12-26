"""Per-tenant SLA policy registry for staleness, fill rates and latency budgets."""

from __future__ import annotations

from dataclasses import dataclass

from ..config import WorkerConfig


@dataclass(frozen=True)
class SLAPolicy:
    tenant_id: str
    staleness_warning_seconds: int = 900
    staleness_critical_seconds: int = 3600
    min_fill_rate_pct: float = 95.0
    max_dlq_depth: int = 10
    max_p95_latency_ms: float = 500.0
    max_variance_cents: int = 0
    alert_cooldown_seconds: int = 300


class SLAPolicyRegistry:
    """Stores per-tenant SLA targets with config-derived defaults."""

    def __init__(self, config: WorkerConfig | None = None):
        self.config = config or WorkerConfig()
        self._policies: dict[str, SLAPolicy] = {}

    def register(self, policy: SLAPolicy) -> None:
        """Register or replace an SLA policy for ``policy.tenant_id``."""

        if policy.staleness_warning_seconds <= 0 or policy.staleness_critical_seconds <= 0:
            raise ValueError("staleness thresholds must be positive")
        if policy.staleness_warning_seconds > policy.staleness_critical_seconds:
            raise ValueError(
                "staleness_warning_seconds cannot exceed staleness_critical_seconds"
            )
        if not 0.0 <= policy.min_fill_rate_pct <= 100.0:
            raise ValueError("min_fill_rate_pct must be between 0 and 100")
        if policy.max_dlq_depth < 0:
            raise ValueError("max_dlq_depth cannot be negative")
        if policy.alert_cooldown_seconds < 0:
            raise ValueError("alert_cooldown_seconds cannot be negative")
        self._policies[policy.tenant_id] = policy

    def get(self, tenant_id: str) -> SLAPolicy:
        """Return the registered SLA policy for ``tenant_id`` or default targets."""

        policy = self._policies.get(tenant_id)
        if policy is not None:
            return policy
        return SLAPolicy(
            tenant_id=tenant_id,
            staleness_warning_seconds=self.config.staleness_warning_seconds,
            staleness_critical_seconds=self.config.staleness_critical_seconds,
            alert_cooldown_seconds=self.config.alert_cooldown_seconds,
        )

    def list_tenants(self) -> list[str]:
        """Return sorted tenant identifiers with custom SLA policies."""

        return sorted(self._policies)

    def evaluate_fill_rate(
        self, tenant_id: str, allocated_units: int, requested_units: int
    ) -> dict:
        """Compute fill rate percentage and whether it meets the tenant SLA."""

        policy = self.get(tenant_id)
        if requested_units <= 0:
            fill_pct = 100.0
        else:
            fill_pct = round(
                (float(allocated_units) / float(requested_units)) * 100.0, 2
            )
        return {
            "tenant_id": tenant_id,
            "fill_rate_pct": fill_pct,
            "target_pct": policy.min_fill_rate_pct,
            "compliant": fill_pct >= policy.min_fill_rate_pct,
        }
