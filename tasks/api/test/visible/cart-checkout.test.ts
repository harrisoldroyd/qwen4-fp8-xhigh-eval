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

test("cart quantities can be changed, merged and removed before checkout", async (t) => {
  const context = await startApp();
  t.after(() => context.close());
  const user = await createUser(context);
  const product = await createProduct(context, { price: 20, stockOnHand: 10 });

  let cart = await addToCart(context, user.id, product.id, 2);
  assert.equal(cart.items[0].quantity, 2);
  assert.equal(cart.subtotal, 40);

  const patched = await api(context.url, `/cart/items/${product.id}`, {
    method: "PATCH",
    userId: user.id,
    body: { quantity: 3 },
  });
  assert.equal(patched.status, 200);
  assert.equal(patched.body.items[0].quantity, 3);

  cart = await api(context.url, "/cart/items", {
    method: "POST",
    userId: user.id,
    body: { productId: product.id, quantity: 1 },
  }).then((response) => response.body);
  assert.equal(cart.items[0].quantity, 4);
  assert.equal(cart.subtotal, 80);

  const removed = await api(context.url, `/cart/items/${product.id}`, {
    method: "DELETE",
    userId: user.id,
  });
  assert.equal(removed.status, 200);
  assert.equal(removed.body.items.length, 0);
  assert.equal(removed.body.subtotal, 0);
});

test("checkout charges the basket, decrements stock and empties the cart", async (t) => {
  const context = await startApp();
  t.after(() => context.close());
  const user = await createUser(context);
  const product = await createProduct(context, { price: 20, stockOnHand: 10 });
  await addToCart(context, user.id, product.id, 2);

  const response = await checkout(context, user.id);
  assert.equal(response.status, 201);
  assert.equal(response.body.order.subtotal, 40);
  assert.equal(response.body.order.tax, 3.4);
  assert.equal(response.body.order.total, 43.4);
  assert.equal(response.body.payment.amount, 43.4);

  const cart = await api(context.url, "/cart", { userId: user.id });
  assert.equal(cart.body.items.length, 0);

  const catalogue = await api(context.url, `/products/${product.id}`);
  assert.equal(catalogue.body.stockOnHand, 8);
  assert.equal(catalogue.body.reserved, 0);

  const orders = await api(context.url, "/orders", { userId: user.id });
  assert.equal(orders.status, 200);
  assert.equal(orders.body.items.length, 1);
  assert.equal(orders.body.items[0].id, response.body.order.id);
});

test("checkout rejects an empty basket", async (t) => {
  const context = await startApp();
  t.after(() => context.close());
  const user = await createUser(context);

  const response = await checkout(context, user.id);
  assert.equal(response.status, 400);
  assert.equal(response.body.error.code, "VALIDATION_ERROR");
});
