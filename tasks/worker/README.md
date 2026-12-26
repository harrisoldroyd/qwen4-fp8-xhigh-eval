# Fulfilment Worker

A fulfilment data and order-processing platform backed by SQLite using only the
Python standard library. It ingests supplier feeds via paginated HTTP
collectors and watched CSV drop directories, normalizes and micro-batches
inbound records, enriches orders with warehouse zone routing, tariffs, and lot
tracking, plans partial fills and split-shipment backorders, delivers signed
outbound webhooks with rate limiting and circuit breaking, tracks feed
freshness and SLA alerts, exports operational and financial audit reports, and
serves an embedded operations dashboard and read-only admin API.

## Requirements

- Python 3.14 (`python3`)
- pytest 9
- Standard library only — no network access, no third-party runtime packages

## Repository layout

```
worker/                      application code
  __main__.py                CLI entry point (init, seed, sync, allocate,
                             cancel, enqueue, run, sweep, sweep-all, compact,
                             reconcile, prune-journal, snapshot, cleanup,
                             flush-webhooks, drain-dlq, status, admin,
                             dashboard, collect-drop, report, audit,
                             prometheus, backorder, health)
  config.py                  WorkerConfig dataclass
  clock.py                   UTC wall-clock and ISO-8601 timestamp helpers
  db.py                      SQLite schema and transaction helpers
  feed.py                    supplier CSV parsing/writing
  inventory.py               feed application, stock, reservations, cache
  allocation.py              order allocation, cancellation and idempotency
  expiry.py                  batch expiry sweep and store-wide sweep
  lease.py                   single-runner leases with monotonic fencing tokens
  snapshots.py               staged inventory snapshot export and publishing
  maintenance.py             idempotency compaction, reconciliation and pruning
  dedupe.py                  duplicate-delivery suppression window
  queue.py                   durable sharded message queue and lease reclaim
  consumer.py                claim -> dedupe -> dispatch -> journal + ack loop
  retry.py                   exponential retry policy and status classification
  idempotency.py             per-tenant result storage
  deadletter.py              dead-letter storage and bounded redrive
  ratelimit.py               per-tenant token buckets
  webhooks.py                signed outbound webhook outbox and circuit breaker
  cleanup.py                 staging/scratch file cleanup
  admin.py                   `/admin/*` HTTP API and WSGI integration
  sharding.py                stable shard routing and worker shard assignment
  journal.py                 completed-message audit rows
  connection.py              transport reconnect telemetry
  collectors/
    http_feed.py             paginated HTTP feed collector (cursor + ETag)
    file_drop.py             CSV directory watcher with checksum deduplication
    metrics_collector.py     rolling window ring buffers and quantiles
    staleness.py             feed freshness and SLA staleness tracker
    checkpoint.py            durable SQLite collector cursor store
    checksum.py              streaming SHA-256 ingestion ledger
    manifest_parser.py       supplier drop sidecar manifest parser
    poller.py                multi-source collector polling scheduler
  processors/
    normalizer.py            SKU, currency and UOM canonicalizer
    enrichment.py            warehouse routing, landed cost and lot stock ledger
    batcher.py               per-tenant micro-batch coalescer
    backorder.py             partial-fill and split-shipment planner
    alerting.py              threshold alert evaluator with cooldown windows
    routing_rules.py         warehouse zone and carrier rule engine
    tariff.py                HS-code customs duty and regional tax schedules
    sku_catalog.py           per-tenant SKU specifications store
    sla_policy.py            per-tenant SLA target registry
    pipeline.py              end-to-end ingestion, enrichment and health pipeline
  reporting/
    exporters.py             CSV, NDJSON and Markdown summary exporters
    prometheus.py            Prometheus 0.0.4 exposition text formatter
    audit_report.py          per-tenant financial valuation & variance auditor
    digest.py                daily/shift operational digest builder
    reconciliation.py        cross-table inventory/lot/snapshot verifier
    ledger_format.py         Markdown, ASCII, CSV and currency formatting
    retention.py             exported report archive catalog and expiry
    templates.py             fill-rate, aging and turn-ratio KPI helpers
  web/
    dashboard.py             embedded HTTP operations dashboard and `/api/*`
    wsgi.py                  PEP 3333 WSGI adapter for dashboard + admin API
    html_views.py            escaped HTML5 dashboard templates
    topology.py              shard, lease, collector and warehouse topology view
    auth.py                  bearer token and tenant-scoped API key auth
    serialization.py         canonical JSON, ETag and content negotiation
    assets.py                embedded CSS stylesheet and SVG status badges
test/visible/                unit and integration test suite
```

Every worker process shares the SQLite file. Write paths use `BEGIN IMMEDIATE`;
reads use short-lived connections. Queue rows carry a shard and per-shard
sequence number so workers preserve per-tenant ordering across shards.
Background jobs coordinate through fenced rows in the `leases` table.

## Quick start

```bash
python3 -m worker init --db demo.sqlite3
python3 -m worker seed --tenant acme --sku SKU-1 --quantity 10 --version 1
printf 'sku,quantity,version\nSKU-1,10,2\n' > supplier.csv
python3 -m worker sync --tenant acme --feed supplier.csv
python3 -m worker allocate --tenant acme --order ord-1 --sku SKU-1 --quantity 2 \
    --idempotency-key ord-1-v1
python3 -m worker cancel --tenant acme --order ord-1
python3 -m worker snapshot --tenant acme --holder worker-1
python3 -m worker report --tenant acme --format markdown
python3 -m worker audit --tenant acme
python3 -m worker prometheus
python3 -m worker status
```

Operations web dashboard and admin API:

```bash
python3 -m worker dashboard --port 8081 --token local-dev-token
python3 -m worker admin --port 8080 --token local-dev-token
```

## Domain notes

- Supplier CSV feeds may include `quantity == 0` for out-of-stock SKUs and extra columns.
- Supplier HTTP retries treat `409` and `429` as retryable alongside `5xx`.
- `/admin/health` is public; other `/admin/*` endpoints require bearer auth.
