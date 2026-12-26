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

test("a full refund is recorded against the payment and order", async (t) => {
  const context = await startApp();
  t.after(() => context.close());
  const user = await createUser(context);
  const product = await createProduct(context, { price: 20, stockOnHand: 5 });
  await addToCart(context, user.id, product.id, 1);

  const purchase = await checkout(context, user.id);
  assert.equal(purchase.status, 201);
  const order = purchase.body.order;
  const payment = purchase.body.payment;

  const refund = await api(context.url, `/orders/${order.id}/refunds`, {
    method: "POST",
    userId: user.id,
    body: { amount: order.total },
  });
  assert.equal(refund.status, 201);
  assert.equal(refund.body.amount, order.total);
  assert.equal(refund.body.status, "succeeded");

  const fetched = await api(context.url, `/orders/${order.id}`, { userId: user.id });
  assert.equal(fetched.body.status, "refunded");
  assert.equal(fetched.body.refundedTotal, order.total);

  const fetchedPayment = await api(context.url, `/payments/${payment.id}`, { userId: user.id });
  assert.equal(fetchedPayment.status, 200);
  assert.equal(fetchedPayment.body.status, "refunded");

  const refunds = await api(context.url, `/orders/${order.id}/refunds`, { userId: user.id });
  assert.equal(refunds.body.items.length, 1);
  assert.equal(context.app.store.refunds.size, 1);
});

test("cancelling an unfulfilled order restores its stock", async (t) => {
  const context = await startApp();
  t.after(() => context.close());
  const user = await createUser(context);
  const product = await createProduct(context, { price: 30, stockOnHand: 4 });
  await addToCart(context, user.id, product.id, 2);
  const purchase = await checkout(context, user.id);
  const order = purchase.body.order;

  const cancelled = await api(context.url, `/orders/${order.id}/cancel`, {
    method: "POST",
    userId: user.id,
  });
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.body.status, "cancelled");

  const catalogue = await api(context.url, `/products/${product.id}`);
  assert.equal(catalogue.body.stockOnHand, 4);
  assert.equal(catalogue.body.reserved, 0);
});

test("admin can mark an order fulfilled", async (t) => {
  const context = await startApp();
  t.after(() => context.close());
  const user = await createUser(context);
  const product = await createProduct(context, { price: 15, stockOnHand: 3 });
  await addToCart(context, user.id, product.id, 1);
  const purchase = await checkout(context, user.id);
  const order = purchase.body.order;

  const fulfilled = await api(context.url, `/admin/orders/${order.id}/fulfill`, {
    method: "POST",
    adminKey: context.app.adminKey,
  });
  assert.equal(fulfilled.status, 200);
  assert.equal(fulfilled.body.status, "fulfilled");
});
