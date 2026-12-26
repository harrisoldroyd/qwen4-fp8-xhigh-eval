"""Paginated HTTP supplier feed collector with cursor checkpointing and ETag caching."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Callable

from .. import clock
from ..config import WorkerConfig
from ..errors import CollectorError
from ..inventory import InventoryService
from ..processors.batcher import MicroBatcher
from ..processors.normalizer import Normalizer
from .checkpoint import CheckpointStore
from .metrics_collector import MetricsCollector
from .staleness import StalenessTracker


@dataclass(frozen=True)
class HttpFeedResponse:
    status_code: int
    items: list[dict] = field(default_factory=list)
    next_cursor: str | None = None
    etag: str | None = None
    last_modified: str | None = None
    has_more: bool = False


FeedTransport = Callable[[str, str | None, dict[str, str]], HttpFeedResponse]


def _default_transport(
    tenant_id: str, cursor: str | None, headers: dict[str, str]
) -> HttpFeedResponse:
    del tenant_id, cursor, headers
    return HttpFeedResponse(status_code=200, items=[], has_more=False)


class HttpFeedCollector:
    """Polls paginated supplier feeds, normalizes records and commits via micro-batches."""

    def __init__(
        self,
        store,
        source_id: str,
        *,
        inventory: InventoryService | None = None,
        config: WorkerConfig | None = None,
        transport: FeedTransport | None = None,
        normalizer: Normalizer | None = None,
        batcher: MicroBatcher | None = None,
        checkpoints: CheckpointStore | None = None,
        staleness: StalenessTracker | None = None,
        metrics: MetricsCollector | None = None,
    ):
        self.store = store
        self.source_id = source_id
        self.config = config or WorkerConfig()
        self.inventory = inventory or InventoryService(store, self.config)
        self.transport = transport or _default_transport
        self.normalizer = normalizer or Normalizer()
        self.checkpoints = checkpoints or CheckpointStore(store)
        self.staleness = staleness or StalenessTracker(store, self.config)
        self.metrics = metrics or MetricsCollector(self.config)
        self.batcher = batcher or MicroBatcher(
            self._commit_batch,
            max_batch_size=self.config.collector_batch_size,
            max_age_seconds=self.config.collector_batch_max_age_seconds,
        )

    def _commit_batch(self, tenant_id: str, rows: list, now_dt) -> dict:
        result = self.inventory.sync_rows(tenant_id, rows, now_dt=now_dt)
        self.metrics.increment(
            "http_feed.rows_committed", result["updated"], tenant_id=tenant_id
        )
        return result

    def poll_once(self, tenant_id: str, now_dt=None) -> dict:
        """Fetch one feed page using stored cursor/ETag state and ingest its items."""

        moment = now_dt or clock.now()
        started = clock.now()
        checkpoint = self.checkpoints.load(tenant_id, self.source_id)
        cursor = checkpoint.cursor if checkpoint is not None else None
        headers: dict[str, str] = {"Accept": "application/json"}
        if checkpoint is not None:
            if checkpoint.etag:
                headers["If-None-Match"] = checkpoint.etag
            if checkpoint.last_modified:
                headers["If-Modified-Since"] = checkpoint.last_modified

        try:
            response = self.transport(tenant_id, cursor, headers)
        except Exception as exc:
            self.staleness.record_poll_error(
                tenant_id, self.source_id, str(exc), now_dt=moment
            )
            self.metrics.increment("http_feed.errors", 1, tenant_id=tenant_id)
            raise CollectorError(
                f"http feed transport failed for {self.source_id}: {exc}"
            ) from exc

        if response.status_code == 304:
            self.staleness.record_poll_success(
                tenant_id, self.source_id, items_received=0, now_dt=moment
            )
            self.metrics.increment("http_feed.not_modified", 1, tenant_id=tenant_id)
            return {
                "tenant_id": tenant_id,
                "source_id": self.source_id,
                "status": "not_modified",
                "items": 0,
                "updated": 0,
                "has_more": False,
                "next_cursor": cursor,
            }

        if response.status_code < 200 or response.status_code >= 300:
            err_msg = f"upstream returned HTTP {response.status_code}"
            self.staleness.record_poll_error(
                tenant_id, self.source_id, err_msg, now_dt=moment
            )
            self.metrics.increment("http_feed.errors", 1, tenant_id=tenant_id)
            raise CollectorError(err_msg)

        updated = 0
        try:
            for raw_item in response.items:
                normalized = self.normalizer.normalize_feed_record(raw_item)
                flushed = self.batcher.add(tenant_id, normalized, now_dt=moment)
                if flushed is not None:
                    updated += int(flushed.get("updated", 0))
            next_cursor = (
                response.next_cursor if response.next_cursor is not None else cursor
            )
            self.checkpoints.save(
                tenant_id,
                self.source_id,
                cursor=next_cursor,
                etag=response.etag,
                last_modified=response.last_modified,
                items_delta=len(response.items),
                now_dt=moment,
            )
            if not response.has_more:
                tail = self.batcher.flush(tenant_id, now_dt=moment)
                updated += int(tail.get("updated", 0))
        except Exception as exc:
            self.staleness.record_poll_error(
                tenant_id, self.source_id, str(exc), now_dt=moment
            )
            self.metrics.increment("http_feed.errors", 1, tenant_id=tenant_id)
            raise

        self.staleness.record_poll_success(
            tenant_id,
            self.source_id,
            items_received=len(response.items),
            now_dt=moment,
        )
        elapsed_ms = max(0.0, (clock.now() - started).total_seconds() * 1000.0)
        self.metrics.record(
            "http_feed.poll_ms", elapsed_ms, tenant_id=tenant_id, now_dt=moment
        )
        return {
            "tenant_id": tenant_id,
            "source_id": self.source_id,
            "status": "ok",
            "items": len(response.items),
            "updated": updated,
            "has_more": response.has_more,
            "next_cursor": next_cursor,
        }

    def poll_all(
        self, tenant_id: str, *, max_pages: int = 20, now_dt=None
    ) -> dict:
        """Drain paginated feed pages until ``has_more`` is False or ``max_pages`` hit."""

        moment = now_dt or clock.now()
        pages = 0
        total_items = 0
        total_updated = 0
        last_status = "ok"
        while pages < max_pages:
            outcome = self.poll_once(tenant_id, now_dt=moment)
            pages += 1
            total_items += outcome["items"]
            total_updated += outcome["updated"]
            last_status = outcome["status"]
            if not outcome["has_more"] or last_status == "not_modified":
                break
        return {
            "tenant_id": tenant_id,
            "source_id": self.source_id,
            "pages": pages,
            "items": total_items,
            "updated": total_updated,
            "status": last_status,
        }
