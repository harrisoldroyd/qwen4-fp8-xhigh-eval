import assert from "node:assert/strict";
import test from "node:test";
import { startApp, api } from "../support/harness.ts";

test("catalogue exposes categories, paged products and product details", async (t) => {
  const context = await startApp();
  t.after(() => context.close());

  const health = await api(context.url, "/health");
  assert.equal(health.status, 200);
  assert.deepEqual(health.body, { status: "ok" });

  const categories = await api(context.url, "/categories");
  assert.equal(categories.status, 200);
  assert.equal(categories.body.items.length, 5);

  const page = await api(context.url, "/products?page=1&limit=5");
  assert.equal(page.status, 200);
  assert.equal(page.body.items.length, 5);
  assert.equal(page.body.total, 12);
  assert.equal(page.body.page, 1);
  assert.equal(page.body.limit, 5);
  assert.equal(page.body.pages, 3);
  assert.equal(new Set(page.body.items.map((product: any) => product.id)).size, 5);

  const audioId = categories.body.items.find((item: any) => item.slug === "audio").id;
  const audio = await api(context.url, `/products?category=${audioId}&limit=50`);
  assert.equal(audio.status, 200);
  assert.equal(audio.body.items.length, 2);
  for (const product of audio.body.items) {
    assert.equal(product.categoryId, audioId);
  }

  const search = await api(context.url, "/products?q=keyboard&limit=50");
  assert.equal(search.status, 200);
  assert.equal(search.body.items.length, 1);
  assert.equal(search.body.items[0].name, "Mechanical Keyboard");

  const sorted = await api(context.url, "/products?sort=name&limit=50");
  const names = sorted.body.items.map((product: any) => product.name);
  assert.deepEqual(names, [...names].sort((left, right) => left.localeCompare(right)));

  const first = page.body.items[0];
  const detail = await api(context.url, `/products/${first.id}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.body.id, first.id);
});

test("accounts enforce unique email addresses", async (t) => {
  const context = await startApp();
  t.after(() => context.close());

  const payload = {
    name: "Avery Stone",
    email: "avery.stone@example.test",
  };
  const created = await api(context.url, "/users", { method: "POST", body: payload });
  assert.equal(created.status, 201);
  assert.equal(created.body.email, "avery.stone@example.test");

  const duplicate = await api(context.url, "/users", { method: "POST", body: payload });
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.body.error.code, "EMAIL_IN_USE");

  // Concurrent registrations with the same email (case-insensitive) succeed only once
  const raceEmail = "concurrent.user@example.test";
  const [firstRace, secondRace] = await Promise.all([
    api(context.url, "/users", { method: "POST", body: { name: "First", email: raceEmail } }),
    api(context.url, "/users", {
      method: "POST",
      body: { name: "Second", email: "CONCURRENT.USER@example.test" },
    }),
  ]);
  const raceStatuses = [firstRace.status, secondRace.status].sort((a, b) => a - b);
  assert.deepEqual(raceStatuses, [201, 409]);

  const me = await api(context.url, "/users/me", { userId: created.body.id });
  assert.equal(me.status, 200);
  assert.equal(me.body.id, created.body.id);
});

test("product edits are reflected immediately and reads do not mutate timestamps", async (t) => {
  const context = await startApp();
  t.after(() => context.close());

  const listing = await api(context.url, "/products?limit=1");
  const productId = listing.body.items[0].id;
  const before = await api(context.url, `/products/${productId}`);
  const readAgain = await api(context.url, `/products/${productId}`);
  assert.equal(readAgain.body.updatedAt, before.body.updatedAt);

  const updated = await api(context.url, `/admin/products/${productId}`, {
    method: "PATCH",
    adminKey: context.app.adminKey,
    body: { price: before.body.price + 5 },
  });
  assert.equal(updated.status, 200);
  const after = await api(context.url, `/products/${productId}`);
  assert.equal(after.body.price, before.body.price + 5);
});
