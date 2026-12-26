import assert from "node:assert/strict";
import test from "node:test";
import {
  startApp,
  api,
  addToCart,
  checkout,
  createProduct,
  createUser,
} from "../support/harness.ts";
import { verifyWebhookSignature } from "../../src/processors/webhookProcessor.ts";
import { parseCsvLine } from "../../src/dashboard/csvExporter.ts";

test("metrics, analytics, audit trail, snapshots and admin dashboard stay live across orders", async (t) => {
  const context = await startApp();
  t.after(() => context.close());

  const user = await createUser(context, "Ops Shopper");
  const product = await createProduct(context, {
    name: "Studio Monitor Stand",
    price: 50,
    stockOnHand: 4,
  });

  await addToCart(context, user.id, product.id, 2);
  const purchase = await checkout(context, user.id);
  assert.equal(purchase.status, 201);

  const fulfilled = await api(context.url, `/admin/orders/${purchase.body.order.id}/fulfill`, {
    method: "POST",
    adminKey: context.app.adminKey,
  });
  assert.equal(fulfilled.status, 200);

  const metrics = await api(context.url, "/admin/metrics", { adminKey: context.app.adminKey });
  assert.equal(metrics.status, 200);
  assert.ok(metrics.body.http.totalRequests >= 4);
  assert.equal(metrics.body.commerce.ordersCreated, 1);
  assert.equal(metrics.body.commerce.ordersFulfilled, 1);
  assert.equal(metrics.body.commerce.grossRevenue, purchase.body.order.total);

  const prom = await api(context.url, "/admin/metrics?format=prometheus", {
    adminKey: context.app.adminKey,
  });
  assert.equal(prom.status, 200);
  assert.equal(typeof prom.body, "string");
  assert.ok(prom.body.includes("commerce_orders_total 1"));

  const analytics = await api(context.url, "/admin/analytics?granularity=day", {
    adminKey: context.app.adminKey,
  });
  assert.equal(analytics.status, 200);
  assert.equal(analytics.body.funnel.totalOrders, 1);
  assert.equal(analytics.body.funnel.fulfilledOrders, 1);
  assert.equal(analytics.body.revenue.grossMerchandiseValue, purchase.body.order.total);
  assert.ok(analytics.body.topProducts.some((p: any) => p.productId === product.id));

  const audit = await api(context.url, "/admin/audit?action=order.created", {
    adminKey: context.app.adminKey,
  });
  assert.equal(audit.status, 200);
  assert.equal(audit.body.chainValid, true);
  assert.equal(audit.body.items.length, 1);
  assert.equal(audit.body.items[0].resourceId, purchase.body.order.id);

  const snap1 = await api(context.url, "/admin/snapshots", {
    method: "POST",
    adminKey: context.app.adminKey,
  });
  assert.equal(snap1.status, 201);
  assert.ok(snap1.body.snapshot.totalSkus >= 13);
  assert.ok(
    snap1.body.snapshot.lowStockAlerts.some(
      (alert: any) => alert.productId === product.id && alert.severity === "critical",
    ),
  );

  const updated = await api(context.url, `/admin/products/${product.id}`, {
    method: "PATCH",
    adminKey: context.app.adminKey,
    body: { stockOnHand: 12 },
  });
  assert.equal(updated.status, 200);

  const snap2 = await api(context.url, "/admin/snapshots", {
    method: "POST",
    adminKey: context.app.adminKey,
  });
  assert.equal(snap2.status, 201);
  assert.ok(snap2.body.delta);
  assert.equal(snap2.body.delta.unitsOnHandDelta, 10);

  const dashboard = await api(context.url, "/admin/dashboard", {
    adminKey: context.app.adminKey,
  });
  assert.equal(dashboard.status, 200);
  assert.ok(dashboard.headers.get("content-type")?.includes("text/html"));
  assert.ok(dashboard.body.includes("Commerce Operations Dashboard"));
  assert.ok(dashboard.body.includes(purchase.body.order.id));

  const diagnostics = await api(context.url, "/admin/diagnostics", {
    adminKey: context.app.adminKey,
  });
  assert.equal(diagnostics.status, 200);
  assert.equal(diagnostics.body.status, "healthy");
  assert.ok(diagnostics.body.checks.every((check: any) => check.status === "pass"));
});

test("webhooks sign payloads with HMAC-SHA256, retry failures, and export orders as CSV and NDJSON", async (t) => {
  const received: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
  let failFirstAttempt = true;

  const context = await startApp({
    webhookTransport: async (req) => {
      received.push(req);
      if (failFirstAttempt) {
        failFirstAttempt = false;
        return { ok: false, statusCode: 503, error: "upstream unavailable" };
      }
      return { ok: true, statusCode: 200 };
    },
  });
  t.after(() => context.close());

  const subRes = await api(context.url, "/admin/webhooks", {
    method: "POST",
    adminKey: context.app.adminKey,
    body: {
      url: "https://hooks.example.test/orders",
      events: ["order.created"],
      secret: "whsec_integration_secret_1234",
      maxAttempts: 3,
    },
  });
  assert.equal(subRes.status, 201);

  const user = await createUser(context, "Webhook Shopper");
  const product = await createProduct(context, {
    name: 'Pro Mic, "Edition 2"',
    price: 40,
    stockOnHand: 10,
  });
  await addToCart(context, user.id, product.id, 1);
  const purchase = await checkout(context, user.id);
  assert.equal(purchase.status, 201);

  const firstDispatch = await api(context.url, "/admin/webhooks/dispatch", {
    method: "POST",
    adminKey: context.app.adminKey,
    body: { forceDue: true },
  });
  assert.equal(firstDispatch.status, 200);
  assert.equal(firstDispatch.body.retrying, 1);

  const secondDispatch = await api(context.url, "/admin/webhooks/dispatch", {
    method: "POST",
    adminKey: context.app.adminKey,
    body: { forceDue: true },
  });
  assert.equal(secondDispatch.status, 200);
  assert.equal(secondDispatch.body.delivered, 1);
  assert.equal(received.length, 2);

  const sigHeader = received[1].headers["x-webhook-signature"];
  const localVerify = verifyWebhookSignature(
    "whsec_integration_secret_1234",
    sigHeader,
    received[1].body,
  );
  assert.equal(localVerify.valid, true);

  const verifyEndpoint = await api(context.url, "/admin/webhooks/verify", {
    method: "POST",
    adminKey: context.app.adminKey,
    body: {
      secret: "whsec_integration_secret_1234",
      signature: sigHeader,
      payload: received[1].body,
    },
  });
  assert.equal(verifyEndpoint.status, 200);
  assert.equal(verifyEndpoint.body.valid, true);

  const csvRes = await api(context.url, "/admin/export/orders.csv", {
    adminKey: context.app.adminKey,
  });
  assert.equal(csvRes.status, 200);
  const lines = csvRes.body.trim().split(/\r?\n/);
  assert.equal(lines.length, 2);
  const cols = parseCsvLine(lines[1]);
  assert.equal(cols[0], purchase.body.order.id);
  assert.ok(cols[4].includes('Pro Mic, "Edition 2" x1'));

  const ndjsonResponse = await fetch(`${context.url}/admin/export/orders.ndjson`, {
    headers: { "x-admin-key": context.app.adminKey },
  });
  assert.equal(ndjsonResponse.status, 200);
  const ndjsonText = await ndjsonResponse.text();
  const ndjsonLines = ndjsonText.trim().split("\n");
  assert.equal(ndjsonLines.length, 1);
  assert.equal(JSON.parse(ndjsonLines[0]).id, purchase.body.order.id);
});
