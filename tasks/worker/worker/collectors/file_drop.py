"""Directory-polling supplier CSV file-drop collector with checksum deduplication."""

from __future__ import annotations

import csv
import shutil
from dataclasses import dataclass
from pathlib import Path

from .. import clock
from ..config import WorkerConfig
from ..errors import FeedError
from ..feed import FeedRow
from ..inventory import InventoryService
from ..processors.normalizer import Normalizer
from .checksum import ChecksumLedger, file_sha256
from .manifest_parser import parse_manifest_file, validate_drop_package
from .metrics_collector import MetricsCollector
from .staleness import StalenessTracker

REQUIRED_DROP_COLUMNS = ("sku", "quantity", "version")


@dataclass(frozen=True)
class DropResult:
    filename: str
    checksum: str
    status: str
    rows: int
    updated: int


class FileDropCollector:
    """Watches a local supplier drop directory and ingests new CSV drops once."""

    def __init__(
        self,
        store,
        source_id: str = "file-drop",
        *,
        inventory: InventoryService | None = None,
        config: WorkerConfig | None = None,
        normalizer: Normalizer | None = None,
        ledger: ChecksumLedger | None = None,
        staleness: StalenessTracker | None = None,
        metrics: MetricsCollector | None = None,
    ):
        self.store = store
        self.source_id = source_id
        self.config = config or WorkerConfig()
        self.inventory = inventory or InventoryService(store, self.config)
        self.normalizer = normalizer or Normalizer()
        self.ledger = ledger or ChecksumLedger(store)
        self.staleness = staleness or StalenessTracker(store, self.config)
        self.metrics = metrics or MetricsCollector(self.config)

    def _iter_csv_records(self, handle):
        for raw_line in handle:
            stripped = raw_line.strip()
            if not stripped or stripped.startswith("#"):
                continue
            yield next(csv.reader([raw_line]))

    def parse_drop(self, path: str | Path) -> list[FeedRow]:
        """Parse and normalize a supplier CSV drop file into ``FeedRow`` items."""

        target = Path(path)
        rows: list[FeedRow] = []
        with open(target, newline="", encoding="utf-8") as handle:
            record_iter = self._iter_csv_records(handle)
            header = next(record_iter, None)
            if not header:
                raise FeedError(f"drop file {target.name} has no header row")
            columns = [col.strip() for col in header]
            missing = [
                required for required in REQUIRED_DROP_COLUMNS if required not in columns
            ]
            if missing:
                raise FeedError(
                    f"drop file {target.name} is missing columns: {', '.join(missing)}"
                )
            for row_index, values in enumerate(record_iter, start=2):
                if len(values) < len(columns):
                    raise FeedError(
                        f"{target.name} row {row_index}: expected {len(columns)} columns, "
                        f"got {len(values)}"
                    )
                raw_record = dict(zip(columns, values))
                sku = (raw_record.get("sku") or "").strip()
                if not sku:
                    raise FeedError(f"{target.name} row {row_index}: missing sku")
                try:
                    qty = int((raw_record.get("quantity") or "").strip())
                    ver = int((raw_record.get("version") or "").strip())
                except ValueError as exc:
                    raise FeedError(
                        f"{target.name} row {row_index}: invalid numeric field for {sku}"
                    ) from exc
                raw_record["sku"] = sku
                raw_record["quantity"] = qty
                raw_record["version"] = ver
                rows.append(self.normalizer.normalize_feed_record(raw_record))
        return rows

    def ingest_file(
        self,
        tenant_id: str,
        csv_path: str | Path,
        *,
        archive_dir: str | Path | None = None,
        now_dt=None,
    ) -> DropResult:
        """Ingest one supplier CSV file if its content hash has not been seen."""

        moment = now_dt or clock.now()
        target = Path(csv_path)
        digest = file_sha256(target)
        if self.ledger.is_ingested(tenant_id, digest):
            self.metrics.increment("file_drop.duplicates", 1, tenant_id=tenant_id)
            return DropResult(
                filename=target.name,
                checksum=digest,
                status="duplicate",
                rows=0,
                updated=0,
            )

        sidecar = target.with_suffix(".manifest.json")
        manifest = parse_manifest_file(sidecar) if sidecar.is_file() else None
        rows = self.parse_drop(target)
        if manifest is not None:
            validate_drop_package(target, manifest, actual_rows=len(rows))

        sync_summary = self.inventory.sync_rows(tenant_id, rows, now_dt=moment)
        self.ledger.record_ingested(
            tenant_id, digest, target.name, len(rows), now_dt=moment
        )
        self.staleness.record_poll_success(
            tenant_id, self.source_id, items_received=len(rows), now_dt=moment
        )
        self.metrics.increment("file_drop.files_ingested", 1, tenant_id=tenant_id)
        self.metrics.increment(
            "file_drop.rows_updated", sync_summary["updated"], tenant_id=tenant_id
        )

        if archive_dir is not None:
            dest_root = Path(archive_dir)
            dest_root.mkdir(parents=True, exist_ok=True)
            shutil.move(str(target), str(dest_root / target.name))
            if sidecar.is_file():
                shutil.move(str(sidecar), str(dest_root / sidecar.name))

        return DropResult(
            filename=target.name,
            checksum=digest,
            status="ingested",
            rows=len(rows),
            updated=int(sync_summary["updated"]),
        )

    def poll_directory(
        self,
        tenant_id: str,
        drop_dir: str | Path,
        *,
        archive_dir: str | Path | None = None,
        now_dt=None,
    ) -> dict:
        """Scan ``drop_dir`` for ``.csv`` files in deterministic sorted order."""

        moment = now_dt or clock.now()
        root = Path(drop_dir)
        if not root.is_dir():
            return {
                "tenant_id": tenant_id,
                "processed": 0,
                "duplicates": 0,
                "rows": 0,
                "updated": 0,
                "results": [],
            }
        results: list[DropResult] = []
        processed = 0
        duplicates = 0
        total_rows = 0
        total_updated = 0
        for candidate in sorted(root.glob("*.csv")):
            if not candidate.is_file():
                continue
            outcome = self.ingest_file(
                tenant_id,
                candidate,
                archive_dir=archive_dir,
                now_dt=moment,
            )
            results.append(outcome)
            if outcome.status == "duplicate":
                duplicates += 1
            else:
                processed += 1
                total_rows += outcome.rows
                total_updated += outcome.updated
        return {
            "tenant_id": tenant_id,
            "processed": processed,
            "duplicates": duplicates,
            "rows": total_rows,
            "updated": total_updated,
            "results": [
                {
                    "filename": item.filename,
                    "checksum": item.checksum,
                    "status": item.status,
                    "rows": item.rows,
                    "updated": item.updated,
                }
                for item in results
            ],
        }
