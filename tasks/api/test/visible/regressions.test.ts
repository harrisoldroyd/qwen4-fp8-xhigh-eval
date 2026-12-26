import assert from "node:assert/strict";
import test from "node:test";
import { startApp, api, createUser, createProduct, addToCart, checkout } from "../support/harness.ts";
import { verifyWebhookSignature } from "../../src/processors/webhookProcessor.ts";
import { ReservationExpiryJob } from "../../src/jobs.ts";

interface Hit {
  product: { id: string };
  available: number;
}
interface Option {
  serviceLevel: string;
  total: number;
}

// d1 — inventory reserve must increment `reserved`, never drive it negative.
test("d1: reserving stock increases the reserved counter", async (t) => {
  const context = await startApp();
  t.after(() => context.close());
  const product = await createProduct(context, { price: 10, stockOnHand: 10 });
  const user = await createUser(context);

  await context.app.services.inventory.reserve(user.id, "grp-d1a", [
    { productId: product.id, quantity: 4 },
  ]);

  const row = context.app.store.products.get(product.id);
  assert.equal(row.reserved, 4, "reserved must increase by the reserved quantity");
  assert.equal(row.stockOnHand, 10);
});

test("d1: availability is never overstated beyond stock on hand", async (t) => {
  const context = await startApp();
  t.after(() => context.close());
  const product = await createProduct(context, { price: 10, stockOnHand: 3 });
  const user = await createUser(context);

  // Reserve all 3, then attempt to reserve 1 more — must be rejected (only 0 available).
  await context.app.services.inventory.reserve(user.id, "grp-d1b", [
    { productId: product.id, quantity: 3 },
  ]);
  await assert.rejects(
    context.app.services.inventory.reserve(user.id, "grp-d1c", [
      { productId: product.id, quantity: 1 },
    ]),
    /available/i,
  );
});

// d2 — checkout idempotency: replaying a key returns the original result, no second order.
test("d2: replaying an idempotency key returns the original order without creating a new one", async (t) => {
  const context = await startApp();
  t.after(() => context.close());
  const user = await createUser(context);
  const product = await createProduct(context, { price: 20, stockOnHand: 10 });
  await addToCart(context, user.id, product.id, 1);

  const first = await checkout(context, user.id, { idempotencyKey: "idem-d2" });
  assert.equal(first.status, 201);

  await addToCart(context, user.id, product.id, 1);
  const replay = await checkout(context, user.id, { idempotencyKey: "idem-d2" });
  assert.equal(replay.status, 201);
  assert.equal(replay.body.order.id, first.body.order.id);
  assert.equal(replay.body.payment.id, first.body.payment.id);

  const orders = await api(context.url, "/orders", { userId: user.id });
  assert.equal(orders.body.items.length, 1);
});

test("d2: a different user reusing an idempotency key cannot link to another user's payment", async (t) => {
  const context = await startApp();
  t.after(() => context.close());
  const userA = await createUser(context);
  const userB = await createUser(context);
  const product = await createProduct(context, { price: 20, stockOnHand: 10 });

  await addToCart(context, userA.id, product.id, 1);
  const first = await checkout(context, userA.id, { idempotencyKey: "shared-key" });
  assert.equal(first.status, 201);

  await addToCart(context, userB.id, product.id, 1);
  const second = await checkout(context, userB.id, { idempotencyKey: "shared-key" });
  if (second.status === 201) {
    assert.notEqual(second.body.payment.id, first.body.payment.id);
    assert.equal(second.body.payment.userId, userB.id);
  } else {
    assert.ok(second.status === 409 || second.status === 400);
  }
});

// d3 — concurrent checkouts for one shopper must not double-spend the basket.
test("d3: concurrent checkouts for the same user produce only one order", async (t) => {
  const context = await startApp();
  t.after(() => context.close());
  const user = await createUser(context);
  const product = await createProduct(context, { price: 10, stockOnHand: 10 });
  await addToCart(context, user.id, product.id, 5);

  const [c1, c2] = await Promise.all([
    api(context.url, "/checkout", { method: "POST", userId: user.id }),
    api(context.url, "/checkout", { method: "POST", userId: user.id }),
  ]);
  const successes = [c1, c2].filter((r) => r.status === 201);
  assert.equal(successes.length, 1, "exactly one concurrent checkout may succeed");

  const orders = await api(context.url, "/orders", { userId: user.id });
  assert.equal(orders.body.items.length, 1);
});

// d4 — a failing transaction must not wipe writes from concurrent transactions.
test("d4: a failing transaction does not roll back another transaction's committed writes", async (t) => {
  const context = await startApp();
  t.after(() => context.close());

  const makeOrder = (id: string) => ({
    id,
    userId: "u-x",
    items: [],
    subtotal: 0,
    discountCode: null,
    discountAmount: 0,
    tax: 0,
    total: 0,
    status: "pending" as const,
    paymentId: null,
    reservationGroupId: "grp-x",
    refundedTotal: 0,
    refundedQuantities: {},
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });

  // Transaction A yields mid-flight so transaction B can interleave, then A fails.
  let releaseA: () => void = () => {};
  const aYielded = new Promise<void>((resolve) => {
    releaseA = resolve;
  });
  const failingA = context.app.store.transaction(async () => {
    await aYielded;
    throw new Error("boom");
  });

  // Let A enter its transaction and reach the yield, then start B so it interleaves with A.
  await new Promise<void>((resolve) => setImmediate(resolve));
  const committedB = context.app.store.transaction(async () => {
    context.app.store.orders.set("ord-survivor", makeOrder("ord-survivor"));
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  releaseA();

  await assert.rejects(failingA);
  await committedB;

  assert.ok(
    context.app.store.orders.has("ord-survivor"),
    "surviving write must persist after an unrelated rollback",
  );
});

// d5 — refunds may only reference a payment belonging to the order being refunded.
test("d5: a refund cannot reference another order's payment id", async (t) => {
  const context = await startApp();
  t.after(() => context.close());
  const user = await createUser(context);
  const product = await createProduct(context, { price: 20, stockOnHand: 10 });

  await addToCart(context, user.id, product.id, 1);
  const orderA = await checkout(context, user.id);
  await addToCart(context, user.id, product.id, 1);
  const orderB = await checkout(context, user.id);

  const paymentA = orderA.body.payment.id;
  const refund = await api(context.url, `/orders/${orderB.body.order.id}/refunds`, {
    method: "POST",
    userId: user.id,
    body: { amount: orderB.body.order.total, paymentId: paymentA },
  });
  assert.notEqual(refund.status, 201, "foreign paymentId must be rejected");
  const payment = await api(context.url, `/payments/${paymentA}`, { userId: user.id });
  assert.equal(payment.body.status, "authorized");
});

// d6 — order state machine: no refund after cancel, no cancel after partial refund.
test("d6: a cancelled order cannot be refunded", async (t) => {
  const context = await startApp();
  t.after(() => context.close());
  const user = await createUser(context);
  const product = await createProduct(context, { price: 20, stockOnHand: 5 });
  await addToCart(context, user.id, product.id, 1);
  const purchase = await checkout(context, user.id);

  const cancelled = await api(context.url, `/orders/${purchase.body.order.id}/cancel`, {
    method: "POST",
    userId: user.id,
  });
  assert.equal(cancelled.status, 200);

  const refund = await api(context.url, `/orders/${purchase.body.order.id}/refunds`, {
    method: "POST",
    userId: user.id,
    body: { amount: purchase.body.order.total },
  });
  assert.equal(refund.status, 409);
});

test("d6: a partially refunded order cannot be cancelled", async (t) => {
  const context = await startApp();
  t.after(() => context.close());
  const user = await createUser(context);
  const product = await createProduct(context, { price: 20, stockOnHand: 5 });
  await addToCart(context, user.id, product.id, 1);
  const purchase = await checkout(context, user.id);

  const refund = await api(context.url, `/orders/${purchase.body.order.id}/refunds`, {
    method: "POST",
    userId: user.id,
    body: { amount: 5 },
  });
  assert.equal(refund.status, 201);

  const cancelled = await api(context.url, `/orders/${purchase.body.order.id}/cancel`, {
    method: "POST",
    userId: user.id,
  });
  assert.equal(cancelled.status, 409);
});

// d7 — webhook signatures are stamped at dispatch time, not enqueue time.
test("d7: a webhook dispatched long after the event still carries a fresh signature timestamp", async (t) => {
  let fakeNow = new Date("2026-01-01T00:00:00Z");
  const received: Array<{ headers: Record<string, string>; body: string }> = [];
  const context = await startApp({
    now: () => fakeNow,
    webhookTransport: async (request) => {
      received.push(request);
      return { ok: true, statusCode: 200 };
    },
  });
  t.after(() => context.close());

  await api(context.url, "/admin/webhooks", {
    method: "POST",
    adminKey: context.app.adminKey,
    body: { url: "https://example.test/hook", events: ["order.created"], secret: "whsec_d7" },
  });
  const user = await createUser(context);
  const product = await createProduct(context, { price: 20, stockOnHand: 5 });
  await addToCart(context, user.id, product.id, 1);
  await checkout(context, user.id);

  fakeNow = new Date(fakeNow.getTime() + 10 * 60 * 1000);
  const dispatch = await api(context.url, "/admin/webhooks/dispatch", {
    method: "POST",
    adminKey: context.app.adminKey,
    body: { forceDue: true },
  });
  assert.equal(dispatch.status, 200);
  assert.equal(received.length, 1);

  const signature = received[0].headers["x-webhook-signature"];
  const result = verifyWebhookSignature("whsec_d7", signature, received[0].body, {
    nowSec: Math.floor(fakeNow.getTime() / 1000),
  });
  assert.equal(result.valid, true, `signature must verify at dispatch time: ${result.reason}`);
});

// d8 — concurrent webhook dispatches must not double-deliver the same delivery.
// The transport yields to the event loop (setImmediate, not a wall-clock timer) so the second
// dispatch interleaves while the first attempt is still in flight.
test("d8: concurrent dispatches deliver each webhook exactly once", async (t) => {
  const received: string[] = [];
  const context = await startApp({
    webhookTransport: async (request) => {
      received.push(request.headers["x-webhook-id"] ?? "");
      // Yield across several event-loop turns so the second concurrent dispatch reaches its
      // delivery loop while this attempt is still in flight. setImmediate is not a wall-clock
      // timer; it just defers to the next check phase.
      for (let i = 0; i < 5; i += 1) {
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      return { ok: true, statusCode: 200 };
    },
  });
  t.after(() => context.close());

  await api(context.url, "/admin/webhooks", {
    method: "POST",
    adminKey: context.app.adminKey,
    body: { url: "https://example.test/hook", events: ["order.created"], secret: "whsec_d8" },
  });
  const user = await createUser(context);
  const product = await createProduct(context, { price: 20, stockOnHand: 5 });
  await addToCart(context, user.id, product.id, 1);
  await checkout(context, user.id);

  await Promise.all([
    api(context.url, "/admin/webhooks/dispatch", { method: "POST", adminKey: context.app.adminKey, body: { forceDue: true } }),
    api(context.url, "/admin/webhooks/dispatch", { method: "POST", adminKey: context.app.adminKey, body: { forceDue: true } }),
  ]);

  assert.equal(
    new Set(received).size,
    received.length,
    `each delivery attempted once, got ${received.length} attempts`,
  );
});

// d9 — shipping quote must ignore a client-supplied subtotal.
test("d9: shipping quote ignores a spoofed subtotal for the free-shipping threshold", async (t) => {
  const context = await startApp();
  t.after(() => context.close());
  const product = await createProduct(context, { price: 5, stockOnHand: 10 });

  const quote = await api(context.url, "/shipping/quote", {
    method: "POST",
    body: {
      destination: { country: "US", region: "CA", postalCode: "90210" },
      items: [{ productId: product.id, quantity: 1 }],
      subtotal: 99999,
    },
  });
  assert.equal(quote.status, 200);
  assert.equal(quote.body.subtotal, 5, "subtotal must be derived from items, not the client value");
  const standard = (quote.body.options as Option[]).find((o) => o.serviceLevel === "standard");
  assert.ok(standard && standard.total > 0, "a 5.00 order must not get free shipping via a spoofed subtotal");
});

// d10 — search index availability must reflect inventory changes.
test("d10: search availability updates after a checkout sells out a product", async (t) => {
  const context = await startApp();
  t.after(() => context.close());
  const product = await createProduct(context, { name: "Zebrafish", price: 10, stockOnHand: 1 });
  const user = await createUser(context);
  await addToCart(context, user.id, product.id, 1);
  await checkout(context, user.id);

  const search = await api(context.url, "/search?q=zebrafish&limit=50");
  const hit = (search.body.items as Hit[]).find((item) => item.product.id === product.id);
  assert.ok(hit, "product must appear in search");
  assert.equal(hit.available, 0, "availability must drop to 0 after selling the last unit");
});

// d11 — category=uncategorized must return products with a null category.
test("d11: catalogue category=uncategorized returns uncategorized products", async (t) => {
  const context = await startApp();
  t.after(() => context.close());
  const orphan = await createProduct(context, { price: 5, stockOnHand: 5, categoryId: null });

  const uncategorized = await api(context.url, "/products?category=uncategorized&limit=50");
  assert.equal(uncategorized.status, 200);
  const ids = uncategorized.body.items.map((p: { id: string }) => p.id);
  assert.ok(ids.includes(orphan.id), "uncategorized product must be returned for category=uncategorized");
});

// d12 — health endpoint status must reflect diagnostics, not a hardcoded "ok".
test("d12: health status reflects an unhealthy diagnostics report", async (t) => {
  const context = await startApp();
  t.after(() => context.close());

  const product = await createProduct(context, { price: 10, stockOnHand: 5 });
  context.app.store.products.get(product.id).reserved = -3;

  const health = await api(context.url, "/health?detail=1");
  assert.equal(health.status, 200);
  assert.equal(health.body.diagnostics.status, "unhealthy");
  assert.notEqual(health.body.status, "ok", "top-level status must not claim ok while unhealthy");
});

// d13 — item refunds work on orders fully discounted to zero taxable amount.
test("d13: item refund succeeds on a 100%-discounted order", async (t) => {
  const context = await startApp();
  t.after(() => context.close());
  await api(context.url, "/admin/discounts", {
    method: "POST",
    adminKey: context.app.adminKey,
    body: { code: "ALL100D13", kind: "percentage", value: 100 },
  });
  const user = await createUser(context);
  const product = await createProduct(context, { price: 20, stockOnHand: 5 });
  await addToCart(context, user.id, product.id, 1);
  const purchase = await checkout(context, user.id, { discountCode: "ALL100D13" });
  assert.equal(purchase.status, 201);

  const refund = await api(context.url, `/orders/${purchase.body.order.id}/refunds`, {
    method: "POST",
    userId: user.id,
    body: { items: [{ productId: product.id, quantity: 1 }] },
  });
  assert.equal(refund.status, 201);
  assert.equal(refund.body.amount, purchase.body.order.total);
});

// d14 — discount validate must reject a code that has exhausted its uses.
test("d14: validating an exhausted discount code is rejected", async (t) => {
  const context = await startApp();
  t.after(() => context.close());
  await api(context.url, "/admin/discounts", {
    method: "POST",
    adminKey: context.app.adminKey,
    body: { code: "ONCE14", kind: "fixed", value: 5, maxUses: 1 },
  });
  const user = await createUser(context);
  const product = await createProduct(context, { price: 20, stockOnHand: 5 });
  await addToCart(context, user.id, product.id, 1);
  await checkout(context, user.id, { discountCode: "ONCE14" });

  const validate = await api(context.url, "/discounts/validate", {
    method: "POST",
    body: { code: "ONCE14", subtotal: 100 },
  });
  assert.equal(validate.status, 422);
});

// d15 — an invalid discount kind must be rejected, not coerced to percentage.
test("d15: creating a discount with an invalid kind is rejected", async (t) => {
  const context = await startApp();
  t.after(() => context.close());
  const created = await api(context.url, "/admin/discounts", {
    method: "POST",
    adminKey: context.app.adminKey,
    body: { code: "BADKIND", kind: "banana", value: 5 },
  });
  assert.equal(created.status, 400);
});

// d16 — an unparseable expiresAt must be rejected, not silently stored as null.
test("d16: creating a discount with an invalid expiresAt is rejected", async (t) => {
  const context = await startApp();
  t.after(() => context.close());
  const created = await api(context.url, "/admin/discounts", {
    method: "POST",
    adminKey: context.app.adminKey,
    body: { code: "BADATE16", kind: "fixed", value: 5, expiresAt: "not-a-date" },
  });
  assert.equal(created.status, 400);
});

// d17 — a negative minSubtotal must be rejected.
test("d17: creating a discount with a negative minSubtotal is rejected", async (t) => {
  const context = await startApp();
  t.after(() => context.close());
  const created = await api(context.url, "/admin/discounts", {
    method: "POST",
    adminKey: context.app.adminKey,
    body: { code: "NEGMIN17", kind: "fixed", value: 5, minSubtotal: -10 },
  });
  assert.equal(created.status, 400);
});

// d18 — the inventory.expired metric must count every released reservation, not one per group.
test("d18: reservation expiry counts each released reservation in the metric", async (t) => {
  const context = await startApp();
  t.after(() => context.close());
  const product = await createProduct(context, { price: 10, stockOnHand: 10 });
  const user = await createUser(context);

  // Two expired held reservations in the SAME group: the metric must count both, not one.
  const expiredAt = new Date(Date.now() - 60_000).toISOString();
  const createdAt = new Date(Date.now() - 120_000).toISOString();
  context.app.store.reservations.set("rsv-d18a", {
    id: "rsv-d18a",
    groupId: "grp-d18",
    userId: user.id,
    productId: product.id,
    quantity: 2,
    status: "held",
    expiresAt: expiredAt,
    createdAt,
  });
  context.app.store.reservations.set("rsv-d18b", {
    id: "rsv-d18b",
    groupId: "grp-d18",
    userId: user.id,
    productId: product.id,
    quantity: 3,
    status: "held",
    expiresAt: expiredAt,
    createdAt,
  });
  const productRow = context.app.store.products.get(product.id);
  productRow.reserved += 5;

  const before = context.app.services.metrics.snapshot().commerce.reservationsExpired;
  const released = await context.app.services.inventory.expireHeldReservations();
  assert.equal(released, 2);
  const after = context.app.services.metrics.snapshot().commerce.reservationsExpired;
  assert.equal(after - before, 2, "metric must count both released reservations, not one per group");
});

// d19 — the reservation expiry job must surface sweep failures instead of swallowing them.
test("d19: reservation expiry job reports sweep errors", async (t) => {
  const context = await startApp();
  t.after(() => context.close());
  const product = await createProduct(context, { price: 10, stockOnHand: 10 });
  const user = await createUser(context);

  // An expired held reservation forces the sweep into the product-read path.
  context.app.store.reservations.set("rsv-d19", {
    id: "rsv-d19",
    groupId: "grp-d19",
    userId: user.id,
    productId: product.id,
    quantity: 1,
    status: "held",
    expiresAt: new Date(Date.now() - 60_000).toISOString(),
    createdAt: new Date(Date.now() - 120_000).toISOString(),
  });

  const repo = context.app.repositories.products;
  const originalFind = repo.findById.bind(repo);
  repo.findById = async () => {
    throw new Error("sweep-boom");
  };

  const errors: unknown[][] = [];
  const originalError = console.error;
  // A standalone job with a short tick fires the same catch-and-log path the app uses.
  const job = new ReservationExpiryJob(context.app.services.inventory, 5);
  const logged = new Promise<boolean>((resolve) => {
    console.error = ((...args: unknown[]): void => {
      errors.push(args);
      console.error = originalError;
      resolve(true);
    }) as typeof console.error;
    // Bounded fallback so a swallowing job fails the assertion instead of hanging the suite.
    // The job's own interval is the mechanism under test; this timeout only bounds the wait.
    setTimeout(() => resolve(false), 500);
  });
  try {
    job.start();
    const didLog = await logged;
    assert.ok(
      didLog && errors.some((args) => args.some((arg) => String(arg).includes("sweep-boom"))),
      "the job must log the sweep failure instead of swallowing it",
    );
  } finally {
    job.stop();
    console.error = originalError;
    repo.findById = originalFind;
  }
});
