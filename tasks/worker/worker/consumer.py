"""Queue consumer loop and message dispatch."""

from __future__ import annotations

import json
from dataclasses import dataclass

from . import clock, journal, queue
from .allocation import AllocationService
from .config import WorkerConfig
from .deadletter import DeadLetterQueue
from .dedupe import DeliveryDedupe
from .errors import UnknownMessageKind
from .expiry import ExpirySweeper
from .idempotency import IdempotencyStore
from .inventory import InventoryService
from .retry import RetryPolicy
from .sharding import ShardRouter
from .webhooks import WebhookDispatcher


@dataclass
class ProcessResult:
    message_id: str
    status: str
    result: dict | None = None
    error: str | None = None


class Consumer:
    def __init__(
        self,
        store,
        config: WorkerConfig | None = None,
        retry_policy: RetryPolicy | None = None,
        inventory: InventoryService | None = None,
        allocator: AllocationService | None = None,
        webhooks: WebhookDispatcher | None = None,
    ):
        self.store = store
        self.config = config or WorkerConfig()
        self.policy = retry_policy or RetryPolicy(
            max_attempts=self.config.max_attempts,
            base_delay_seconds=self.config.base_delay_seconds,
            max_delay_seconds=self.config.max_delay_seconds,
            jitter_seconds=self.config.jitter_seconds,
        )
        self.inventory = inventory or InventoryService(store, self.config)
        self.idempotency = IdempotencyStore(store)
        self.webhooks = webhooks or WebhookDispatcher(store, self.config)
        self.allocator = allocator or AllocationService(
            store, self.inventory, self.idempotency, webhooks=self.webhooks
        )
        self.dead_letters = DeadLetterQueue(
            store, max_redrives=self.config.max_dlq_redrives
        )
        self.sweeper = ExpirySweeper(store, self.inventory, self.config)
        self.dedupe = DeliveryDedupe(store, self.config.dedupe_window_seconds)
        self.router = ShardRouter(self.config.shard_count)

    def enqueue_for_tenant(
        self,
        *,
        message_id: str,
        tenant_id: str,
        kind: str,
        payload: dict,
        sequence: int = 0,
        now_dt=None,
    ) -> int:
        """Route a message to the tenant's shard and enqueue it."""

        shard = self.router.route(tenant_id)
        with self.store.transaction() as conn:
            queue.enqueue(
                conn,
                message_id=message_id,
                tenant_id=tenant_id,
                kind=kind,
                payload=json.dumps(payload, sort_keys=True),
                now_dt=now_dt,
                shard=shard,
                sequence=sequence,
            )
        return shard

    def process_one(
        self, worker_id: str = "worker-1", now_dt=None
    ) -> ProcessResult | None:
        """Claim and process at most one ready message."""

        moment = now_dt or clock.now()
        message = queue.claim(
            self.store, worker_id, moment, self.config.lease_seconds
        )
        if message is None:
            return None
        if not self._delivery_is_new(message, moment):
            self._finish(message, {"status": "duplicate"}, moment)
            return ProcessResult(
                message_id=message["message_id"],
                status="duplicate",
            )
        try:
            result = self._dispatch(message, moment)
        except Exception as exc:  # noqa: BLE001 - classified by retry policy
            status = self._on_failure(message, exc, moment)
            return ProcessResult(
                message_id=message["message_id"],
                status=status,
                error=str(exc),
            )
        self._finish(message, result, moment)
        return ProcessResult(
            message_id=message["message_id"],
            status="processed",
            result=result,
        )

    def _idempotency_key(self, message) -> str:
        payload = json.loads(message["payload"])
        supplied = payload.get("idempotency_key")
        if supplied:
            return f"{message['tenant_id']}:{supplied}"
        return f"{message['tenant_id']}:{message['message_id']}"

    def _dispatch(self, message, moment) -> dict:
        payload = json.loads(message["payload"])
        kind = message["kind"]
        if kind == "allocation":
            return self.allocator.allocate(
                payload["tenant_id"],
                payload["order_id"],
                payload["lines"],
                self._idempotency_key(message),
                now_dt=moment,
                webhook_endpoint=payload.get("webhook_endpoint"),
            )
        if kind == "inventory_sync":
            return self.inventory.sync_from_feed(
                payload["tenant_id"], payload["feed_path"], now_dt=moment
            )
        if kind == "expiry_sweep":
            return self.sweeper.sweep(payload["tenant_id"], now_dt=moment)
        if kind == "webhook_send":
            response = self.webhooks.send_direct(
                tenant_id=payload["tenant_id"],
                endpoint=payload["endpoint"],
                event_type=payload.get("event_type", "order.event"),
                payload=payload.get("body", {}),
                now_dt=moment,
            )
            return {"status_code": response.status_code, "body": response.body}
        raise UnknownMessageKind(kind)

    def _finish(self, message, result, moment=None) -> None:
        with self.store.transaction() as conn:
            queue.ack(conn, message["message_id"])
            journal.record(conn, message, result, now_dt=moment)

    def _delivery_is_new(self, message, moment) -> bool:
        payload = json.loads(message["payload"])
        event_id = payload.get("event_id")
        produced_at = payload.get("produced_at")
        if not event_id or not produced_at:
            return True
        # A message that has already been attempted is a retry of the same
        # event, not a duplicate delivery; the dedupe row written by the first
        # attempt must not suppress it.
        if int(message.get("attempts") or 0) > 1:
            return True
        return self.dedupe.accept(
            message["tenant_id"],
            event_id,
            clock.parse(produced_at),
            moment,
        )

    def _on_failure(self, message, exc: Exception, moment) -> str:
        attempts = int(message.get("attempts") or 0)
        if self.policy.should_retry(attempts):
            delay = self.policy.delay_for(attempts)
            retry_at = clock.seconds_later(moment, delay)
            with self.store.transaction() as conn:
                queue.requeue(conn, message["message_id"], retry_at)
            return "retrying"
        self.dead_letters.add(
            message_id=message["message_id"],
            tenant_id=message["tenant_id"],
            payload=message["payload"],
            error=str(exc),
            attempts=attempts,
            now_dt=moment,
        )
        return "dead"

    def run_cycle(
        self,
        worker_id: str = "worker-1",
        max_messages: int = 100,
        now_dt=None,
    ) -> int:
        """Reclaim lapsed leases, drain eligible dead letters and process messages."""

        moment = now_dt or clock.now()
        queue.reclaim_expired(self.store, moment)
        self.dead_letters.drain(moment, self.config.dlq_retention_seconds)
        processed = 0
        while processed < max_messages:
            outcome = self.process_one(worker_id, now_dt=moment)
            if outcome is None:
                break
            processed += 1
        return processed
