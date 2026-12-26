"""Multi-source collector polling scheduler and backoff coordinator."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timedelta
from pathlib import Path

from .. import clock
from ..config import WorkerConfig
from .file_drop import FileDropCollector
from .http_feed import HttpFeedCollector
from .metrics_collector import MetricsCollector
from .staleness import StalenessTracker


@dataclass
class PollSource:
    tenant_id: str
    source_id: str
    kind: str
    interval_seconds: int = 60
    http_collector: HttpFeedCollector | None = None
    file_collector: FileDropCollector | None = None
    drop_dir: Path | None = None
    archive_dir: Path | None = None
    next_poll_at: datetime | None = None
    consecutive_failures: int = 0


@dataclass(frozen=True)
class PollCycleReport:
    polled: int
    skipped: int
    errors: int
    items_ingested: int
    outcomes: list[dict] = field(default_factory=list)


class CollectorPoller:
    """Schedules and executes registered HTTP and file-drop collectors."""

    def __init__(
        self,
        store,
        *,
        config: WorkerConfig | None = None,
        staleness: StalenessTracker | None = None,
        metrics: MetricsCollector | None = None,
    ):
        self.store = store
        self.config = config or WorkerConfig()
        self.staleness = staleness or StalenessTracker(store, self.config)
        self.metrics = metrics or MetricsCollector(self.config)
        self._sources: dict[tuple[str, str], PollSource] = {}

    def register_http(
        self,
        tenant_id: str,
        collector: HttpFeedCollector,
        *,
        interval_seconds: int = 60,
    ) -> PollSource:
        """Register an HTTP feed collector for scheduled polling."""

        source = PollSource(
            tenant_id=tenant_id,
            source_id=collector.source_id,
            kind="http",
            interval_seconds=max(1, int(interval_seconds)),
            http_collector=collector,
        )
        self._sources[(tenant_id, collector.source_id)] = source
        return source

    def register_file_drop(
        self,
        tenant_id: str,
        collector: FileDropCollector,
        drop_dir: str | Path,
        *,
        archive_dir: str | Path | None = None,
        interval_seconds: int = 60,
    ) -> PollSource:
        """Register a directory-watching file-drop collector."""

        source = PollSource(
            tenant_id=tenant_id,
            source_id=collector.source_id,
            kind="file_drop",
            interval_seconds=max(1, int(interval_seconds)),
            file_collector=collector,
            drop_dir=Path(drop_dir),
            archive_dir=Path(archive_dir) if archive_dir is not None else None,
        )
        self._sources[(tenant_id, collector.source_id)] = source
        return source

    def registered_sources(self, tenant_id: str | None = None) -> list[dict]:
        """Return metadata for all registered collector sources."""

        entries = []
        for (tid, sid), src in sorted(self._sources.items()):
            if tenant_id is not None and tid != tenant_id:
                continue
            entries.append(
                {
                    "tenant_id": tid,
                    "source_id": sid,
                    "kind": src.kind,
                    "interval_seconds": src.interval_seconds,
                    "consecutive_failures": src.consecutive_failures,
                    "next_poll_at": (
                        clock.timestamp(src.next_poll_at)
                        if src.next_poll_at is not None
                        else None
                    ),
                }
            )
        return entries

    def run_due(self, now_dt=None) -> PollCycleReport:
        """Poll every registered source whose scheduled poll time has arrived."""

        moment = now_dt or clock.now()
        polled = 0
        skipped = 0
        errors = 0
        items_ingested = 0
        outcomes: list[dict] = []

        for (_tid, _sid), src in sorted(self._sources.items()):
            if src.next_poll_at is not None and moment < src.next_poll_at:
                skipped += 1
                continue
            polled += 1
            try:
                if src.kind == "http" and src.http_collector is not None:
                    res = src.http_collector.poll_all(src.tenant_id, now_dt=moment)
                    count = int(res.get("items", 0))
                elif (
                    src.kind == "file_drop"
                    and src.file_collector is not None
                    and src.drop_dir is not None
                ):
                    res = src.file_collector.poll_directory(
                        src.tenant_id,
                        src.drop_dir,
                        archive_dir=src.archive_dir,
                        now_dt=moment,
                    )
                    count = int(res.get("rows", 0))
                else:
                    res = {"status": "unconfigured"}
                    count = 0
                src.consecutive_failures = 0
                src.next_poll_at = moment + timedelta(seconds=src.interval_seconds)
                items_ingested += count
                outcomes.append(
                    {
                        "tenant_id": src.tenant_id,
                        "source_id": src.source_id,
                        "kind": src.kind,
                        "status": "ok",
                        "items": count,
                        "detail": res,
                    }
                )
            except Exception as exc:  # noqa: BLE001 - isolate failing source
                src.consecutive_failures += 1
                backoff = min(
                    src.interval_seconds * (2 ** min(src.consecutive_failures, 5)),
                    3600,
                )
                src.next_poll_at = moment + timedelta(seconds=backoff)
                errors += 1
                self.staleness.record_poll_error(
                    src.tenant_id, src.source_id, str(exc), now_dt=moment
                )
                self.metrics.increment(
                    "poller.errors", 1, tenant_id=src.tenant_id
                )
                outcomes.append(
                    {
                        "tenant_id": src.tenant_id,
                        "source_id": src.source_id,
                        "kind": src.kind,
                        "status": "error",
                        "error": str(exc),
                    }
                )

        self.metrics.set_gauge("poller.registered_sources", float(len(self._sources)))
        return PollCycleReport(
            polled=polled,
            skipped=skipped,
            errors=errors,
            items_ingested=items_ingested,
            outcomes=outcomes,
        )
