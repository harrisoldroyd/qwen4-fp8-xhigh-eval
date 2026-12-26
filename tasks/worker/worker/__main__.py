"""Command line entry point for the fulfilment worker."""

from __future__ import annotations

import argparse
import json
import sys

from . import clock, queue
from .admin import AdminApp, serve
from .allocation import AllocationService
from .collectors.file_drop import FileDropCollector
from .collectors.poller import CollectorPoller
from .config import WorkerConfig
from .consumer import Consumer
from .db import Store
from .deadletter import DeadLetterQueue
from .expiry import ExpirySweeper
from .idempotency import IdempotencyStore
from .inventory import InventoryService
from .lease import LeaseRegistry
from .maintenance import IdempotencyCompactor, JournalArchiver, RestockReconciler
from .processors.pipeline import IngestionPipeline
from .reporting.audit_report import AuditReportBuilder
from .reporting.exporters import SummaryExporter
from .reporting.ledger_format import render_ascii_table
from .reporting.prometheus import PrometheusFormatter
from .sharding import shard_for
from .snapshots import SnapshotService
from .web.dashboard import DashboardApp, serve_dashboard
from .webhooks import WebhookDispatcher


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="worker", description="Fulfilment queue worker"
    )
    parser.add_argument("--db", default="worker.sqlite3", help="SQLite database path")
    sub = parser.add_subparsers(dest="command", required=True)

    sub.add_parser("init", help="create the database schema")

    seed = sub.add_parser("seed", help="set an absolute stock quantity")
    seed.add_argument("--tenant", required=True)
    seed.add_argument("--sku", required=True)
    seed.add_argument("--quantity", type=int, required=True)
    seed.add_argument("--version", type=int, default=1)

    sync = sub.add_parser("sync", help="apply a supplier feed file")
    sync.add_argument("--tenant", required=True)
    sync.add_argument("--feed", required=True)

    allocate = sub.add_parser("allocate", help="allocate an order directly")
    allocate.add_argument("--tenant", required=True)
    allocate.add_argument("--order", required=True)
    allocate.add_argument("--sku", required=True)
    allocate.add_argument("--quantity", type=int, required=True)
    allocate.add_argument("--idempotency-key", required=True)

    cancel = sub.add_parser("cancel", help="release open reservations of an order")
    cancel.add_argument("--tenant", required=True)
    cancel.add_argument("--order", required=True)

    enqueue = sub.add_parser("enqueue", help="enqueue a JSON payload")
    enqueue.add_argument(
        "--kind",
        required=True,
        choices=["allocation", "inventory_sync", "expiry_sweep", "webhook_send"],
    )
    enqueue.add_argument("--payload", help="JSON payload (defaults to stdin)")
    enqueue.add_argument("--message-id", default=None)
    enqueue.add_argument("--shard", type=int, default=None)
    enqueue.add_argument("--sequence", type=int, default=0)

    run = sub.add_parser("run", help="process the ready queue")
    run.add_argument("--cycles", type=int, default=1)
    run.add_argument("--worker", default="worker-1")
    run.add_argument("--max-messages", type=int, default=100)

    sweep = sub.add_parser("sweep", help="expire stale reservations")
    sweep.add_argument("--tenant", required=True)
    sweep.add_argument("--batch-size", type=int, default=None)

    sub.add_parser("sweep-all", help="expire stale reservations for every tenant")

    compact = sub.add_parser("compact", help="prune completed idempotency results")
    compact.add_argument("--tenant", required=True)
    compact.add_argument("--older-than", type=int, default=86400)

    reconcile = sub.add_parser(
        "reconcile", help="rebuild cached stock for a completed result"
    )
    reconcile.add_argument("--tenant", required=True)
    reconcile.add_argument("--key", required=True)

    prune = sub.add_parser("prune-journal", help="prune aged journal rows by prefix")
    prune.add_argument("--tenant", required=True)
    prune.add_argument("--prefix", required=True)
    prune.add_argument("--older-than", type=int, default=86400)

    snapshot = sub.add_parser("snapshot", help="publish a tenant inventory snapshot")
    snapshot.add_argument("--tenant", required=True)
    snapshot.add_argument("--holder", default="worker-1")
    snapshot.add_argument("--staging-dir", default=None)

    cleanup_cmd = sub.add_parser("cleanup", help="remove stale staging files")
    cleanup_cmd.add_argument("--staging-dir", default=None)

    sub.add_parser("flush-webhooks", help="deliver pending outbox webhooks")
    sub.add_parser("drain-dlq", help="redrive eligible dead letters")
    sub.add_parser("status", help="print queue and dead-letter counts")

    admin = sub.add_parser("admin", help="serve the read-only admin API")
    admin.add_argument("--host", default="127.0.0.1")
    admin.add_argument("--port", type=int, default=8080)
    admin.add_argument("--token", default=None)

    dash = sub.add_parser("dashboard", help="serve the embedded ops web dashboard")
    dash.add_argument("--host", default="127.0.0.1")
    dash.add_argument("--port", type=int, default=8081)
    dash.add_argument("--token", default=None)

    collect_drop = sub.add_parser("collect-drop", help="ingest supplier CSV drop directory")
    collect_drop.add_argument("--tenant", required=True)
    collect_drop.add_argument("--drop-dir", required=True)
    collect_drop.add_argument("--archive-dir", default=None)

    report = sub.add_parser("report", help="export a tenant fulfilment summary")
    report.add_argument("--tenant", required=True)
    report.add_argument(
        "--format",
        choices=["csv", "ndjson", "markdown", "table"],
        default="markdown",
    )
    report.add_argument("--out", default=None)

    audit = sub.add_parser("audit", help="run per-tenant valuation and inventory audit")
    audit.add_argument("--tenant", required=True)

    sub.add_parser("prometheus", help="print Prometheus exposition metrics")

    bo = sub.add_parser("backorder", help="plan a split order or fulfill pending backorders")
    bo.add_argument("--tenant", required=True)
    bo.add_argument("--order", default=None)
    bo.add_argument("--sku", default=None)
    bo.add_argument("--quantity", type=int, default=0)
    bo.add_argument("--idempotency-key", default=None)
    bo.add_argument("--fulfill-pending", action="store_true")

    health = sub.add_parser("health", help="evaluate SLA health and alert rules")
    health.add_argument("--tenant", required=True)
    return parser


def _services(store: Store):
    config = WorkerConfig()
    inventory = InventoryService(store, config)
    idempotency = IdempotencyStore(store)
    webhooks = WebhookDispatcher(store, config)
    allocator = AllocationService(store, inventory, idempotency, webhooks=webhooks)
    return config, inventory, idempotency, allocator, webhooks


def _cmd_enqueue(store: Store, config: WorkerConfig, args) -> int:
    raw = args.payload if args.payload is not None else sys.stdin.read()
    payload = json.loads(raw)
    tenant_id = payload.get("tenant_id")
    if not tenant_id:
        raise SystemExit("payload must contain tenant_id")
    message_id = (
        args.message_id
        or f"{tenant_id}:msg-{clock.timestamp().replace(':', '').replace('.', '')}"
    )
    shard = (
        args.shard
        if args.shard is not None
        else shard_for(tenant_id, config.shard_count)
    )
    with store.transaction() as conn:
        queue.enqueue(
            conn,
            message_id=message_id,
            tenant_id=tenant_id,
            kind=args.kind,
            payload=json.dumps(payload),
            shard=shard,
            sequence=args.sequence,
        )
    print(json.dumps({"enqueued": message_id, "shard": shard}))
    return 0


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    store = Store(args.db)

    if args.command == "init":
        store.initialize()
        print(f"initialised {args.db}")
        return 0
    if args.command == "admin":
        store.initialize()
        app = AdminApp(store, token=args.token)
        server = serve(app, host=args.host, port=args.port)
        print(f"admin listening on http://{args.host}:{server.server_port}")
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
        finally:
            server.server_close()
        return 0
    if args.command == "dashboard":
        store.initialize()
        app = DashboardApp(store, token=args.token)
        server = serve_dashboard(app, host=args.host, port=args.port)
        print(f"dashboard listening on http://{args.host}:{server.server_port}")
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
        finally:
            server.server_close()
        return 0

    store.initialize()
    config, inventory, idempotency, allocator, webhooks = _services(store)

    if args.command == "seed":
        inventory.set_stock(args.tenant, args.sku, args.quantity, args.version)
        print(f"seeded {args.sku}={args.quantity} (version {args.version})")
        return 0
    if args.command == "sync":
        print(json.dumps(inventory.sync_from_feed(args.tenant, args.feed)))
        return 0
    if args.command == "allocate":
        result = allocator.allocate(
            args.tenant,
            args.order,
            [{"sku": args.sku, "quantity": args.quantity}],
            args.idempotency_key,
        )
        print(json.dumps(result, indent=2))
        return 0
    if args.command == "cancel":
        print(json.dumps(allocator.cancel_order(args.tenant, args.order)))
        return 0
    if args.command == "sweep-all":
        print(json.dumps(ExpirySweeper(store, inventory, config).sweep_all()))
        return 0
    if args.command == "compact":
        compactor = IdempotencyCompactor(store, inventory, idempotency)
        removed = compactor.compact(args.tenant, args.older_than)
        print(json.dumps({"removed": removed}))
        return 0
    if args.command == "reconcile":
        reconciler = RestockReconciler(store, inventory, idempotency)
        print(json.dumps(reconciler.reconcile(args.tenant, args.key)))
        return 0
    if args.command == "prune-journal":
        archiver = JournalArchiver(store)
        removed = archiver.prune_prefix(args.tenant, args.prefix, args.older_than)
        print(json.dumps({"removed": removed}))
        return 0
    if args.command == "snapshot":
        svc = SnapshotService(store, inventory, LeaseRegistry(store), config)
        print(
            json.dumps(
                svc.publish_snapshot(
                    args.tenant, args.holder, staging_dir=args.staging_dir
                )
            )
        )
        return 0
    if args.command == "cleanup":
        svc = SnapshotService(store, inventory, LeaseRegistry(store), config)
        removed = svc.cleanup_staging(staging_dir=args.staging_dir)
        print(json.dumps({"removed": removed}))
        return 0
    if args.command == "flush-webhooks":
        print(json.dumps(webhooks.deliver_pending()))
        return 0
    if args.command == "enqueue":
        return _cmd_enqueue(store, config, args)
    if args.command == "run":
        consumer = Consumer(
            store,
            config,
            inventory=inventory,
            allocator=allocator,
            webhooks=webhooks,
        )
        processed = 0
        for _ in range(max(1, args.cycles)):
            processed += consumer.run_cycle(args.worker, args.max_messages)
        print(
            json.dumps(
                {"processed": processed, "queues": queue.status_counts(store)}
            )
        )
        return 0
    if args.command == "sweep":
        sweeper = ExpirySweeper(store, inventory, config)
        print(json.dumps(sweeper.sweep(args.tenant, batch_size=args.batch_size)))
        return 0
    if args.command == "drain-dlq":
        dlq = DeadLetterQueue(store, max_redrives=config.max_dlq_redrives)
        print(
            json.dumps(
                {"redriven": dlq.drain(clock.now(), config.dlq_retention_seconds)}
            )
        )
        return 0
    if args.command == "status":
        dlq = DeadLetterQueue(store, max_redrives=config.max_dlq_redrives)
        print(
            json.dumps(
                {
                    "messages": queue.status_counts(store),
                    "dead_letters": len(dlq.pending()),
                    "webhooks": webhooks.status_counts(),
                }
            )
        )
        return 0
    if args.command == "collect-drop":
        collector = FileDropCollector(store, inventory=inventory, config=config)
        poller = CollectorPoller(store, config=config)
        poller.register_file_drop(
            args.tenant,
            collector,
            args.drop_dir,
            archive_dir=args.archive_dir,
        )
        cycle = poller.run_due()
        print(
            json.dumps(
                {
                    "polled": cycle.polled,
                    "errors": cycle.errors,
                    "items_ingested": cycle.items_ingested,
                    "outcomes": cycle.outcomes,
                }
            )
        )
        return 0
    if args.command == "report":
        exporter = SummaryExporter(store, config)
        if args.format == "csv":
            output = exporter.export_csv(args.tenant, destination=args.out)
        elif args.format == "ndjson":
            output = exporter.export_ndjson(args.tenant, destination=args.out)
        elif args.format == "table":
            digest = exporter.digests.build(tenant_id=args.tenant)
            output = render_ascii_table(
                ["Metric", "Value"],
                [
                    ["Tenant", args.tenant],
                    ["SKUs", digest.inventory_skus],
                    ["On Hand", digest.total_on_hand],
                    ["Fill Rate", f"{digest.fill_rate_pct:.2f}%"],
                    ["Open Backorders", digest.open_backorders],
                    ["Open Alerts", digest.open_alerts],
                ],
            )
        else:
            output = exporter.export_markdown(args.tenant, destination=args.out)
        print(output)
        return 0
    if args.command == "audit":
        builder = AuditReportBuilder(store)
        report = builder.build_tenant_report(args.tenant)
        print(json.dumps(builder.to_dict(report), indent=2))
        return 0
    if args.command == "prometheus":
        print(PrometheusFormatter(store, config=config).render(), end="")
        return 0
    if args.command == "backorder":
        pipeline = IngestionPipeline(
            store, config, inventory=inventory, allocator=allocator
        )
        if args.fulfill_pending:
            print(
                json.dumps(
                    pipeline.backorders.fulfill_pending(args.tenant, sku=args.sku)
                )
            )
            return 0
        if not args.order or not args.sku or args.quantity <= 0:
            raise SystemExit("backorder requires --order, --sku and --quantity > 0")
        idem = args.idempotency_key or f"{args.order}:idem"
        print(
            json.dumps(
                pipeline.process_order(
                    args.tenant, args.order, args.sku, args.quantity, idem
                )
            )
        )
        return 0
    if args.command == "health":
        pipeline = IngestionPipeline(
            store, config, inventory=inventory, allocator=allocator
        )
        print(json.dumps(pipeline.evaluate_tenant_health(args.tenant), indent=2))
        return 0
    raise SystemExit(f"unknown command: {args.command}")


if __name__ == "__main__":
    raise SystemExit(main())
