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

test("full-text search ranks by BM25, filters by price and stock, and returns facets", async (t) => {
  const context = await startApp();
  t.after(() => context.close());

  const outOfStock = await createProduct(context, {
    name: "Mechanical Studio Amplifier",
    description: "Reference amplifier for monitoring studios.",
    price: 299,
    stockOnHand: 0,
  });

  const allMatches = await api(context.url, "/search?q=mechanical");
  assert.equal(allMatches.status, 200);
  assert.ok(allMatches.body.total >= 2);
  assert.ok(allMatches.body.items.some((hit: any) => hit.product.id === outOfStock.id));
  assert.ok(allMatches.body.facets.priceBuckets.length === 4);

  const inStockOnly = await api(context.url, "/search?q=mechanical&inStock=true");
  assert.equal(inStockOnly.status, 200);
  assert.ok(!inStockOnly.body.items.some((hit: any) => hit.product.id === outOfStock.id));

  const cachedSecond = await api(context.url, "/search?q=mechanical&inStock=true");
  assert.equal(cachedSecond.status, 200);
  assert.equal(cachedSecond.body.cacheHit, true);

  const updated = await api(context.url, `/admin/products/${outOfStock.id}`, {
    method: "PATCH",
    adminKey: context.app.adminKey,
    body: { stockOnHand: 5, price: 249 },
  });
  assert.equal(updated.status, 200);

  const afterRestock = await api(context.url, "/search?q=mechanical&inStock=true");
  assert.equal(afterRestock.status, 200);
  assert.equal(afterRestock.body.cacheHit, false);
  const found = afterRestock.body.items.find((hit: any) => hit.product.id === outOfStock.id);
  assert.ok(found);
  assert.equal(found.product.price, 249);
});

test("shipping quotes resolve domestic and international zones with free-shipping thresholds", async (t) => {
  const context = await startApp();
  t.after(() => context.close());

  const user = await createUser(context);
  const product = await createProduct(context, {
    name: "Lightweight Beanie",
    price: 20,
    stockOnHand: 20,
  });

  const domesticPaid = await api(context.url, "/shipping/quote", {
    method: "POST",
    body: {
      destination: { country: "US", region: "CA", postalCode: "94107" },
      items: [{ productId: product.id, quantity: 2 }],
    },
  });
  assert.equal(domesticPaid.status, 200);
  assert.equal(domesticPaid.body.zone, "US_LOCAL");
  assert.equal(domesticPaid.body.options.length, 3);
  const paidStandard = domesticPaid.body.options.find((opt: any) => opt.serviceLevel === "standard");
  assert.equal(paidStandard.freeShippingApplied, false);
  assert.ok(paidStandard.total > 0);

  await addToCart(context, user.id, product.id, 4);
  const domesticFree = await api(context.url, "/shipping/quote", {
    method: "POST",
    userId: user.id,
    body: {
      destination: { country: "US", region: "CA", postalCode: "94107" },
    },
  });
  assert.equal(domesticFree.status, 200);
  const freeStandard = domesticFree.body.options.find((opt: any) => opt.serviceLevel === "standard");
  assert.equal(freeStandard.freeShippingApplied, true);
  assert.equal(freeStandard.total, 0);

  const intlQuote = await api(context.url, "/shipping/quote", {
    method: "POST",
    body: {
      destination: { country: "DE", postalCode: "10115" },
      items: [{ productId: product.id, quantity: 1 }],
    },
  });
  assert.equal(intlQuote.status, 200);
  assert.equal(intlQuote.body.zone, "INTL_TIER1");
  assert.equal(intlQuote.body.options.length, 2);
});

test("item-level partial refund refunds a single line item cleanly", async (t) => {
  const context = await startApp();
  t.after(() => context.close());

  const user = await createUser(context);
  const itemA = await createProduct(context, { name: "Item Alpha", price: 20, stockOnHand: 10 });
  const itemB = await createProduct(context, { name: "Item Beta", price: 20, stockOnHand: 10 });

  await addToCart(context, user.id, itemA.id, 1);
  await addToCart(context, user.id, itemB.id, 1);

  const purchase = await checkout(context, user.id);
  assert.equal(purchase.status, 201);
  const orderId = purchase.body.order.id;

  const partial = await api(context.url, `/orders/${orderId}/refunds`, {
    method: "POST",
    userId: user.id,
    body: { items: [{ productId: itemA.id, quantity: 1 }] },
  });
  assert.equal(partial.status, 201);
  assert.equal(partial.body.amount, 21.7);

  const order = await api(context.url, `/orders/${orderId}`, { userId: user.id });
  assert.equal(order.body.status, "partially_refunded");
  assert.equal(order.body.refundedTotal, 21.7);
});
