"""Threshold and anomaly alert evaluator with cooldown suppression windows."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime

from .. import clock
from ..config import WorkerConfig
from ..errors import AlertError


@dataclass(frozen=True)
class AlertRule:
    name: str
    metric: str
    comparator: str
    threshold: float
    severity: str = "warning"
    cooldown_seconds: int = 300


@dataclass(frozen=True)
class AlertEvent:
    alert_id: int
    tenant_id: str
    rule_name: str
    severity: str
    metric_value: float
    threshold: float
    message: str
    fired_at: str


VALID_COMPARATORS = frozenset({"gt", "gte", "lt", "lte"})
VALID_SEVERITIES = frozenset({"info", "warning", "critical"})


class AlertEvaluator:
    """Evaluates per-tenant operational metrics against rules with cooldown windows."""

    def __init__(
        self,
        store,
        config: WorkerConfig | None = None,
        rules: list[AlertRule] | None = None,
    ):
        self.store = store
        self.config = config or WorkerConfig()
        self._rules: dict[str, AlertRule] = {}
        self._last_fired: dict[str, datetime] = {}
        for rule in rules or self._default_rules():
            self.register_rule(rule)

    def _default_rules(self) -> list[AlertRule]:
        cooldown = self.config.alert_cooldown_seconds
        return [
            AlertRule(
                name="stale_feed",
                metric="feed_age_seconds",
                comparator="gte",
                threshold=float(self.config.staleness_critical_seconds),
                severity="critical",
                cooldown_seconds=cooldown,
            ),
            AlertRule(
                name="high_dlq_depth",
                metric="dlq_depth",
                comparator="gt",
                threshold=10.0,
                severity="warning",
                cooldown_seconds=cooldown,
            ),
            AlertRule(
                name="low_fill_rate",
                metric="fill_rate_pct",
                comparator="lt",
                threshold=95.0,
                severity="warning",
                cooldown_seconds=cooldown,
            ),
            AlertRule(
                name="latency_spike",
                metric="p95_latency_ms",
                comparator="gt",
                threshold=500.0,
                severity="warning",
                cooldown_seconds=cooldown,
            ),
            AlertRule(
                name="variance_breach",
                metric="variance_cents",
                comparator="gt",
                threshold=0.0,
                severity="critical",
                cooldown_seconds=cooldown,
            ),
        ]

    def register_rule(self, rule: AlertRule) -> None:
        """Validate and register an alert rule by name."""

        if not rule.name.strip():
            raise AlertError("alert rule name cannot be empty")
        if rule.comparator not in VALID_COMPARATORS:
            raise AlertError(f"unsupported comparator: {rule.comparator!r}")
        if rule.severity not in VALID_SEVERITIES:
            raise AlertError(f"unsupported severity: {rule.severity!r}")
        if rule.cooldown_seconds < 0:
            raise AlertError("cooldown_seconds cannot be negative")
        self._rules[rule.name] = rule

    def list_rules(self) -> list[AlertRule]:
        """Return all registered rules sorted by rule name."""

        return [self._rules[name] for name in sorted(self._rules)]

    def evaluate(
        self,
        tenant_id: str,
        observations: dict[str, float],
        *,
        now_dt=None,
    ) -> list[AlertEvent]:
        """Evaluate all matching rules for ``tenant_id`` and persist non-suppressed alerts."""

        moment = now_dt or clock.now()
        fired: list[AlertEvent] = []
        for rule in self.list_rules():
            if rule.metric not in observations:
                continue
            observed = float(observations[rule.metric])
            if not self._matches(observed, rule.comparator, rule.threshold):
                continue
            if self._in_cooldown(tenant_id, rule.name, rule.cooldown_seconds, moment):
                continue
            event = self._persist_alert(tenant_id, rule, observed, moment)
            self._last_fired[(tenant_id, rule.name)] = moment
            fired.append(event)
        return fired

    def _matches(self, value: float, comparator: str, threshold: float) -> bool:
        if comparator == "gt":
            return value > threshold
        if comparator == "gte":
            return value >= threshold
        if comparator == "lt":
            return value < threshold
        return value <= threshold

    def _in_cooldown(
        self,
        tenant_id: str,
        rule_name: str,
        cooldown_seconds: int,
        moment: datetime,
    ) -> bool:
        if cooldown_seconds <= 0:
            return False
        cached = self._last_fired.get((tenant_id, rule_name))
        if cached is not None:
            elapsed = (moment - cached).total_seconds()
            if 0.0 <= elapsed < cooldown_seconds:
                return True
        with self.store.read() as conn:
            row = conn.execute(
                "SELECT MAX(fired_at) AS last_at FROM alerts "
                "WHERE rule_name = ? AND tenant_id = ?",
                (rule_name, tenant_id),
            ).fetchone()
        if row is None or not row["last_at"]:
            return False
        elapsed = (moment - clock.parse(row["last_at"])).total_seconds()
        return 0.0 <= elapsed < cooldown_seconds

    def _persist_alert(
        self,
        tenant_id: str,
        rule: AlertRule,
        observed: float,
        moment: datetime,
    ) -> AlertEvent:
        now_iso = clock.timestamp(moment)
        message = (
            f"{rule.name}: {rule.metric}={observed} breached "
            f"{rule.comparator} {rule.threshold}"
        )
        with self.store.transaction() as conn:
            cursor = conn.execute(
                "INSERT INTO alerts "
                "(tenant_id, rule_name, severity, metric_value, threshold, "
                " message, fired_at, acknowledged) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, 0)",
                (
                    tenant_id,
                    rule.name,
                    rule.severity,
                    observed,
                    rule.threshold,
                    message,
                    now_iso,
                ),
            )
            alert_id = int(cursor.lastrowid)
        return AlertEvent(
            alert_id=alert_id,
            tenant_id=tenant_id,
            rule_name=rule.name,
            severity=rule.severity,
            metric_value=observed,
            threshold=rule.threshold,
            message=message,
            fired_at=now_iso,
        )

    def acknowledge(self, alert_id: int) -> bool:
        """Mark a persisted alert as acknowledged."""

        with self.store.transaction() as conn:
            updated = conn.execute(
                "UPDATE alerts SET acknowledged = 1 WHERE id = ?",
                (int(alert_id),),
            )
        return updated.rowcount == 1

    def list_alerts(
        self,
        tenant_id: str | None = None,
        *,
        unacknowledged_only: bool = False,
    ) -> list[dict]:
        """List persisted alerts filtered by tenant and acknowledgement state."""

        clauses: list[str] = []
        params: list = []
        if tenant_id is not None:
            clauses.append("tenant_id = ?")
            params.append(tenant_id)
        if unacknowledged_only:
            clauses.append("acknowledged = 0")
        where = f"WHERE {' AND '.join(clauses)} " if clauses else ""
        with self.store.read() as conn:
            rows = conn.execute(
                f"SELECT * FROM alerts {where}ORDER BY id",
                tuple(params),
            ).fetchall()
        return [dict(row) for row in rows]
