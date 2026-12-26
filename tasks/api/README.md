# Commerce API

A self-contained commerce backend written in TypeScript and run directly by Node 22. It has zero runtime dependencies and stores all state in memory, so it starts immediately and runs completely offline.

The service provides a product catalogue with categories and pagination, full-text BM25 product search with facets, shipping rate quoting, one-cart-per-shopper baskets, discount codes, checkout with inventory reservations and payment authorisation, order history, cancellations, fulfilment, full and partial (amount or item-level) refunds, background reservation expiry, operational metrics, hash-chained audit trails, inventory snapshots, revenue analytics, outbound HMAC-signed webhooks, CSV/NDJSON exports, and an embedded admin dashboard.

## Requirements

- Node.js 22.12 or newer
- No `npm install` step is required

TypeScript source is executed with Node's built-in type stripping. Pass `--experimental-strip-types` when invoking Node directly; the npm scripts handle this automatically.

## Run the service

```sh
npm start
```

The server listens on `127.0.0.1:3000` by default. Override the port with `PORT` and the admin key with `ADMIN_KEY`.

```sh
PORT=4100 ADMIN_KEY=secret npm start
```

The in-memory store is seeded with five categories, twelve products (including two with no category), and demo discount codes `WELCOME10` and `SAVE5` on each fresh start.

### Authentication headers

| Header | Used by |
| --- | --- |
| `x-user-id` | Cart, checkout, orders, refunds and payment lookups |
| `x-admin-key` | Catalogue/discount/fulfilment admin, metrics, audit, webhooks, exports and dashboard |
| `Idempotency-Key` | Checkout payment authorisation |

Create a shopper with `POST /users`; the returned `id` is used as `x-user-id`. The default admin key is `local-admin`.

## API overview

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/health` | Liveness check (`?detail=1` includes diagnostics) |
| `POST` | `/users` | Register a shopper |
| `GET` | `/users/me` | Current shopper |
| `GET` | `/categories` | List categories |
| `GET` | `/products` | Catalogue: `page`, `limit`, `category`, `q`, `sort` |
| `GET` | `/products/:id` | Product detail and stock counters |
| `GET` | `/search` | Full-text BM25 search: `q`, `category`, `inStock`, `minPrice`, `maxPrice`, `sort`, `page`, `limit` |
| `POST` | `/shipping/quote` | Zone & parcel shipping quote for items or current cart |
| `GET` | `/cart` | Current basket |
| `POST` | `/cart/items` | Add `{ productId, quantity }` |
| `PATCH` | `/cart/items/:productId` | Set a line quantity, including zero |
| `DELETE` | `/cart/items/:productId` | Remove a line |
| `DELETE` | `/cart` | Empty the basket |
| `POST` | `/discounts/validate` | Validate `{ code, subtotal }` |
| `POST` | `/checkout` | Reserve stock, authorise payment and place the order |
| `GET` | `/orders` | Current shopper's orders |
| `GET` | `/orders/:id` | One order |
| `POST` | `/orders/:id/cancel` | Cancel an unfulfilled order |
| `POST` | `/orders/:id/refunds` | Refund `{ amount, paymentId? }` or `{ items: [{ productId, quantity }], paymentId? }` |
| `GET` | `/orders/:id/refunds` | Refund history |
| `POST` | `/orders/:id/payments/retry` | Retry authorisation with `{ amount }` |
| `GET` | `/payments/:id` | One payment |
| `POST` | `/admin/products` | Create a product |
| `PATCH` | `/admin/products/:id` | Update a product |
| `POST` | `/admin/categories` | Create a category |
| `POST` | `/admin/discounts` | Create a discount code |
| `POST` | `/admin/orders/:id/fulfill` | Mark an order fulfilled |
| `GET` | `/admin/dashboard` | Server-rendered HTML operations dashboard |
| `GET` | `/admin/metrics` | Latency & commerce metrics JSON (`?format=prometheus` for Prometheus text) |
| `GET` | `/admin/analytics` | Funnel conversion, GMV, category revenue & time-series report |
| `GET` | `/admin/audit` | Queryable hash-chained audit trail |
| `GET` | `/admin/snapshots` | List inventory snapshots & latest delta |
| `POST` | `/admin/snapshots` | Capture a new inventory snapshot |
| `GET` | `/admin/webhooks` | Webhook subscriptions & delivery queue summary |
| `POST` | `/admin/webhooks` | Register an outbound webhook subscription |
| `POST` | `/admin/webhooks/dispatch` | Dispatch pending/due webhook deliveries |
| `POST` | `/admin/webhooks/verify` | Verify an `X-Webhook-Signature` HMAC-SHA256 header |
| `GET` | `/admin/export/orders.csv` | Export orders as RFC-4180 CSV |
| `GET` | `/admin/export/orders.ndjson` | Export orders as NDJSON |
| `GET` | `/admin/export/products.csv` | Export products as RFC-4180 CSV |
| `GET` | `/admin/diagnostics` | Deep store, inventory, audit & queue consistency diagnostics |

`category` accepts a category id, `all`, or `uncategorized`.

Example:

```sh
USER=$(curl -s -X POST localhost:3000/users \
  -H 'content-type: application/json' \
  -d '{"name":"Sam","email":"sam@example.test"}' | node -pe 'JSON.parse(require("fs").readFileSync(0)).id')

curl -s "localhost:3000/products?limit=5&sort=name"
curl -s "localhost:3000/search?q=headphones&inStock=true"
curl -s -X POST localhost:3000/cart/items \
  -H "x-user-id: $USER" -H 'content-type: application/json' \
  -d '{"productId":"<product id>","quantity":2}'
curl -s -X POST localhost:3000/checkout \
  -H "x-user-id: $USER" -H 'idempotency-key: basket-001' \
  -H 'content-type: application/json' -d '{}'
```

## Scripts

```sh
npm start
npm run test:visible
```

All tests use `node:test`, bind only to an ephemeral loopback port, and require no network access.

## Layout

```
src/
  app.ts                         application assembly and seed data
  server.ts                      HTTP entry point
  http.ts                        routing, request parsing and error mapping
  types.ts                       domain and API types
  store.ts                       in-memory store with transactional rollback
  repositories.ts                persistence layer
  users.ts                       registration and lookup
  catalogue.ts                   categories, products, filtering and product cache
  cart.ts                        basket operations
  discounts.ts                   validation, usage limits and discount maths
  inventory.ts                   reservations, commits, releases and expiry
  orders.ts                      order creation, ownership, cancellation, fulfilment
  payments.ts                    simulated gateway and payment service
  refunds.ts                     amount and item-level refund lifecycle
  checkout.ts                    checkout orchestration and order totals
  jobs.ts                        reservation expiry background job
  errors.ts                      typed application errors
  utils.ts                       money, ids, timestamps and query helpers
  collectors/
    eventBus.ts                  in-process domain event bus & dead-letter buffer
    metricsCollector.ts          HTTP latency histograms, counters & Prometheus export
    auditLog.ts                  hash-chained append-only audit trail
    snapshotCollector.ts         inventory valuation snapshots, alerts & deltas
  processors/
    analyticsProcessor.ts        funnel conversion, GMV rollups & time-series analytics
    webhookProcessor.ts          outbound webhook queue, HMAC-SHA256 signing & retries
    shippingProcessor.ts         zone resolution, parcel weights & rate quoting
    searchIndex.ts               BM25 inverted index, stemming, facets & query cache
  dashboard/
    dashboardHtml.ts             server-rendered HTML admin operations dashboard
    csvExporter.ts               RFC-4180 CSV & NDJSON exporters
    healthDiagnostics.ts         runtime & store invariant diagnostics
test/
  visible/                       regression tests for core and ops functionality
  support/                       HTTP and fixture helpers
```

## Domain notes

- `POST` endpoints with optional payloads treat an empty request body as `{}`.
- `GET /products` defaults `page=1`, `limit=10`, clamps `limit` to `50`, and accepts `category=uncategorized`.
- Checkout applies 8.5% USD tax to the post-discount subtotal with half-up two-decimal rounding.
