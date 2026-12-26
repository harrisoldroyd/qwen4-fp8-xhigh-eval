"""Outbound fulfilment webhook delivery with signing, rate limiting and circuit breaking."""

from __future__ import annotations

import hashlib
import hmac
import json
import threading
from dataclasses import dataclass
from typing import Callable

from . import clock
from .config import WorkerConfig
from .connection import ConnectionMonitor
from .errors import CircuitOpenError
from .ratelimit import RateLimiter
from .retry import RetryPolicy, should_retry_status


@dataclass(frozen=True)
class WebhookResponse:
    status_code: int
    body: str = ""


@dataclass
class _EndpointCircuit:
    mode: str = "closed"
    consecutive_failures: int = 0
    opened_at: float = 0.0
    half_open_probes: int = 0


class CircuitBreaker:
    """Per-endpoint circuit breaker for downstream webhook targets."""

    def __init__(
        self,
        failure_threshold: int = 3,
        recovery_seconds: float = 30.0,
        half_open_max_probes: int = 1,
    ):
        self.failure_threshold = max(1, int(failure_threshold))
        self.recovery_seconds = float(recovery_seconds)
        self.half_open_max_probes = max(1, int(half_open_max_probes))
        self._states: dict[str, _EndpointCircuit] = {}
        self._lock = threading.Lock()

    def allow_request(self, endpoint: str, now_dt=None) -> bool:
        """Return True if a request to ``endpoint`` may proceed."""

        moment = now_dt or clock.now()
        stamp = moment.timestamp()
        with self._lock:
            state = self._states.get(endpoint)
            if state is None or state.mode == "closed":
                return True
            if state.mode == "open":
                if stamp - state.opened_at < self.recovery_seconds:
                    return False
                state.mode = "half_open"
                state.half_open_probes = 0
                return True
            return state.half_open_probes < self.half_open_max_probes

    def record_success(self, endpoint: str) -> None:
        """Record a successful delivery and close the circuit when probes pass."""

        with self._lock:
            state = self._states.get(endpoint)
            if state is None:
                return
            if state.mode == "half_open":
                state.half_open_probes += 1
                if state.half_open_probes >= self.half_open_max_probes:
                    state.mode = "closed"
                    state.consecutive_failures = 0
                    state.half_open_probes = 0
            else:
                state.consecutive_failures = 0

    def record_failure(self, endpoint: str, now_dt=None) -> None:
        """Record a failed delivery and open the circuit when the threshold trips."""

        moment = now_dt or clock.now()
        stamp = moment.timestamp()
        with self._lock:
            state = self._states.setdefault(endpoint, _EndpointCircuit())
            if state.mode == "half_open":
                state.mode = "open"
                state.opened_at = stamp
                state.half_open_probes = 0
                state.consecutive_failures = self.failure_threshold
                return
            state.consecutive_failures += 1
            if state.consecutive_failures >= self.failure_threshold:
                state.mode = "open"
                state.opened_at = stamp
                state.half_open_probes = 0

    def mode(self, endpoint: str) -> str:
        """Return the current breaker state for ``endpoint``."""

        with self._lock:
            state = self._states.get(endpoint)
            return state.mode if state is not None else "closed"


def _default_transport(
    endpoint: str, headers: dict[str, str], body: str
) -> WebhookResponse:
    """In-process transport stub used when no external transport is configured."""

    if not endpoint or not headers or not body:
        return WebhookResponse(status_code=400, body="invalid request")
    return WebhookResponse(status_code=200, body="ok")


class WebhookDispatcher:
    """Persists and delivers signed webhook events from the outbox table."""

    def __init__(
        self,
        store,
        config: WorkerConfig | None = None,
        transport: Callable[[str, dict[str, str], str], WebhookResponse] | None = None,
        rate_limiter: RateLimiter | None = None,
        connection_monitor: ConnectionMonitor | None = None,
        circuit_breaker: CircuitBreaker | None = None,
    ):
        self.store = store
        self.config = config or WorkerConfig()
        self.transport = transport or _default_transport
        self.rate_limiter = rate_limiter or RateLimiter(
            self.config.rate_limit_per_second,
            self.config.rate_limit_burst,
        )
        self.connection_monitor = connection_monitor or ConnectionMonitor()
        self.circuit_breaker = circuit_breaker or CircuitBreaker(
            failure_threshold=self.config.circuit_failure_threshold,
            recovery_seconds=self.config.circuit_recovery_seconds,
            half_open_max_probes=self.config.circuit_half_open_max_probes,
        )
        self.policy = RetryPolicy(
            max_attempts=self.config.webhook_max_attempts,
            base_delay_seconds=self.config.base_delay_seconds,
            max_delay_seconds=self.config.max_delay_seconds,
            jitter_seconds=self.config.jitter_seconds,
        )

    def sign_payload(self, body: str, epoch_seconds: int) -> str:
        """Compute the HMAC-SHA256 signature for an outbound webhook body."""

        signed_at = clock.timestamp(clock.from_epoch(epoch_seconds))
        message = f"{signed_at}.{body}".encode("utf-8")
        digest = hmac.new(
            self.config.webhook_signing_secret.encode("utf-8"),
            message,
            hashlib.sha256,
        ).hexdigest()
        return f"sha256={digest}"

    def enqueue_event(
        self,
        *,
        tenant_id: str,
        endpoint: str,
        event_type: str,
        payload: dict,
        now_dt=None,
    ) -> int:
        """Queue an outbound webhook event for asynchronous delivery."""

        moment = now_dt or clock.now()
        now_iso = clock.timestamp(moment)
        body = json.dumps(payload, sort_keys=True)
        with self.store.transaction() as conn:
            cursor = conn.execute(
                "INSERT INTO webhook_outbox "
                "(tenant_id, endpoint, event_type, payload, status, attempts, "
                " next_attempt_at, created_at, updated_at) "
                "VALUES (?, ?, ?, ?, 'pending', 0, ?, ?, ?)",
                (tenant_id, endpoint, event_type, body, now_iso, now_iso, now_iso),
            )
            return int(cursor.lastrowid)

    def send_direct(
        self,
        *,
        tenant_id: str,
        endpoint: str,
        event_type: str,
        payload: dict,
        now_dt=None,
    ) -> WebhookResponse:
        """Send one webhook immediately through the circuit breaker."""

        moment = now_dt or clock.now()
        if not self.circuit_breaker.allow_request(endpoint, now_dt=moment):
            raise CircuitOpenError(endpoint)
        epoch_seconds = int(moment.timestamp())
        body = json.dumps(payload, sort_keys=True)
        headers = {
            "Content-Type": "application/json",
            "X-Worker-Tenant": tenant_id,
            "X-Worker-Event": event_type,
            "X-Worker-Timestamp": str(epoch_seconds),
            "X-Worker-Signature": self.sign_payload(body, epoch_seconds),
        }
        try:
            response = self.transport(endpoint, headers, body)
        except Exception as exc:
            self.connection_monitor.record_error(str(exc))
            self.connection_monitor.reconnect()
            self.circuit_breaker.record_failure(endpoint, now_dt=moment)
            raise
        if 200 <= response.status_code < 300:
            self.circuit_breaker.record_success(endpoint)
        elif should_retry_status(response.status_code):
            self.circuit_breaker.record_failure(endpoint, now_dt=moment)
        return response

    def deliver_pending(self, now_dt=None, limit: int = 50) -> dict:
        """Deliver due pending webhook events up to ``limit`` rows."""

        moment = now_dt or clock.now()
        now_iso = clock.timestamp(moment)
        with self.store.read() as conn:
            rows = conn.execute(
                "SELECT id, tenant_id, endpoint, event_type, payload, attempts "
                "FROM webhook_outbox "
                "WHERE status = 'pending' AND next_attempt_at <= ? "
                "ORDER BY id LIMIT ?",
                (now_iso, limit),
            ).fetchall()

        delivered = 0
        retrying = 0
        failed = 0
        deferred = 0

        for row in rows:
            endpoint = row["endpoint"]
            tenant_id = row["tenant_id"]
            if not self.circuit_breaker.allow_request(endpoint, now_dt=moment):
                self._defer_event(
                    row["id"],
                    clock.seconds_later(moment, self.config.circuit_recovery_seconds),
                    now_iso,
                )
                deferred += 1
                continue

            if not self.rate_limiter.allow(tenant_id, now_dt=moment):
                next_slot = self.rate_limiter.next_available_at(
                    tenant_id, now_dt=moment
                )
                self._defer_event(
                    row["id"],
                    clock.timestamp(next_slot),
                    now_iso,
                )
                deferred += 1
                continue

            epoch_seconds = int(moment.timestamp())
            headers = {
                "Content-Type": "application/json",
                "X-Worker-Tenant": tenant_id,
                "X-Worker-Event": row["event_type"],
                "X-Worker-Timestamp": str(epoch_seconds),
                "X-Worker-Signature": self.sign_payload(row["payload"], epoch_seconds),
            }
            try:
                response = self.transport(endpoint, headers, row["payload"])
            except Exception as exc:  # noqa: BLE001 - classified into retry/failure
                self.connection_monitor.record_error(str(exc))
                self.connection_monitor.reconnect()
                self.circuit_breaker.record_failure(endpoint, now_dt=moment)
                outcome = self._record_failure(
                    row["id"],
                    int(row["attempts"]) + 1,
                    str(exc),
                    moment,
                )
                if outcome == "failed":
                    failed += 1
                else:
                    retrying += 1
                continue

            if 200 <= response.status_code < 300:
                self.circuit_breaker.record_success(endpoint)
                self._mark_delivered(row["id"], int(row["attempts"]) + 1, now_iso)
                delivered += 1
            elif should_retry_status(response.status_code):
                self.circuit_breaker.record_failure(endpoint, now_dt=moment)
                outcome = self._record_failure(
                    row["id"],
                    int(row["attempts"]) + 1,
                    f"http {response.status_code}",
                    moment,
                )
                if outcome == "failed":
                    failed += 1
                else:
                    retrying += 1
            else:
                self._mark_failed(
                    row["id"],
                    int(row["attempts"]) + 1,
                    f"http {response.status_code}",
                    now_iso,
                )
                failed += 1

        return {
            "delivered": delivered,
            "retrying": retrying,
            "failed": failed,
            "deferred": deferred,
        }

    def _defer_event(self, event_id: int, next_at: str, now_iso: str) -> None:
        with self.store.transaction() as conn:
            conn.execute(
                "UPDATE webhook_outbox SET next_attempt_at = ?, updated_at = ? "
                "WHERE id = ? AND status = 'pending'",
                (next_at, now_iso, event_id),
            )

    def _mark_delivered(self, event_id: int, attempts: int, now_iso: str) -> None:
        with self.store.transaction() as conn:
            conn.execute(
                "UPDATE webhook_outbox SET status = 'delivered', attempts = ?, "
                "last_error = NULL, updated_at = ? WHERE id = ?",
                (attempts, now_iso, event_id),
            )

    def _mark_failed(
        self, event_id: int, attempts: int, error: str, now_iso: str
    ) -> None:
        with self.store.transaction() as conn:
            conn.execute(
                "UPDATE webhook_outbox SET status = 'failed', attempts = ?, "
                "last_error = ?, updated_at = ? WHERE id = ?",
                (attempts, error, now_iso, event_id),
            )

    def _record_failure(
        self, event_id: int, attempts: int, error: str, moment
    ) -> str:
        now_iso = clock.timestamp(moment)
        if self.policy.should_retry(attempts):
            delay = self.policy.delay_for(attempts)
            next_at = clock.seconds_later(moment, delay)
            with self.store.transaction() as conn:
                conn.execute(
                    "UPDATE webhook_outbox SET attempts = ?, next_attempt_at = ?, "
                    "last_error = ?, updated_at = ? WHERE id = ?",
                    (attempts, next_at, error, now_iso, event_id),
                )
            return "retrying"
        self._mark_failed(event_id, attempts, error, now_iso)
        return "failed"

    def status_counts(self) -> dict[str, int]:
        """Return counts of webhook outbox rows grouped by status."""

        with self.store.read() as conn:
            rows = conn.execute(
                "SELECT status, COUNT(*) AS total FROM webhook_outbox GROUP BY status"
            ).fetchall()
        return {row["status"]: int(row["total"]) for row in rows}
