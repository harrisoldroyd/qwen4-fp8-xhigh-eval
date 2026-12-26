import { randomUUID } from "node:crypto";
import type { Application, ApplicationOptions } from "../../src/app.ts";
import { createApplication } from "../../src/app.ts";

export interface TestApplication {
  app: Application;
  url: string;
  close(): Promise<void>;
}

export interface ApiResponse {
  status: number;
  body: any;
  headers: Headers;
}

export async function startApp(options: ApplicationOptions = {}): Promise<TestApplication> {
  const app = await createApplication(options);
  const url = await app.start(0);
  return {
    app,
    url,
    async close() {
      await app.close();
    },
  };
}

export async function api(
  baseUrl: string,
  path: string,
  options: {
    method?: string;
    body?: unknown;
    userId?: string;
    adminKey?: string;
    headers?: Record<string, string>;
  } = {},
): Promise<ApiResponse> {
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  if (options.body !== undefined) headers["content-type"] = "application/json";
  if (options.userId) headers["x-user-id"] = options.userId;
  if (options.adminKey) headers["x-admin-key"] = options.adminKey;
  const response = await fetch(`${baseUrl}${path}`, {
    method: options.method ?? "GET",
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await response.text();
  let body: any = null;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
  }
  return { status: response.status, body, headers: response.headers };
}

export async function createUser(
  context: TestApplication,
  name = "Test Shopper",
): Promise<{ id: string; name: string; email: string; createdAt: string }> {
  const email = `shopper-${randomUUID()}@example.test`;
  const response = await api(context.url, "/users", {
    method: "POST",
    body: { name, email },
  });
  if (response.status !== 201) {
    throw new Error(`Could not create user: ${response.status} ${JSON.stringify(response.body)}`);
  }
  return response.body;
}

export async function createProduct(
  context: TestApplication,
  input: {
    name?: string;
    description?: string;
    price: number;
    stockOnHand?: number;
    categoryId?: string | null;
  },
): Promise<any> {
  const response = await api(context.url, "/admin/products", {
    method: "POST",
    adminKey: context.app.adminKey,
    body: {
      name: input.name ?? `Test Product ${randomUUID().slice(0, 8)}`,
      description: input.description ?? "A product created for an integration test.",
      price: input.price,
      stockOnHand: input.stockOnHand ?? 50,
      categoryId: input.categoryId ?? null,
    },
  });
  if (response.status !== 201) {
    throw new Error(`Could not create product: ${response.status} ${JSON.stringify(response.body)}`);
  }
  return response.body;
}

export async function createDiscount(
  context: TestApplication,
  input: {
    code?: string;
    kind: "percentage" | "fixed";
    value: number;
    minSubtotal?: number;
    expiresAt?: string | null;
    maxUses?: number | null;
  },
): Promise<any> {
  const response = await api(context.url, "/admin/discounts", {
    method: "POST",
    adminKey: context.app.adminKey,
    body: {
      code: input.code ?? `TEST${randomUUID().slice(0, 6).toUpperCase()}`,
      kind: input.kind,
      value: input.value,
      minSubtotal: input.minSubtotal ?? 0,
      expiresAt: input.expiresAt ?? null,
      maxUses: input.maxUses ?? null,
    },
  });
  if (response.status !== 201) {
    throw new Error(
      `Could not create discount: ${response.status} ${JSON.stringify(response.body)}`,
    );
  }
  return response.body;
}

export async function addToCart(
  context: TestApplication,
  userId: string,
  productId: string,
  quantity: number,
): Promise<any> {
  const response = await api(context.url, "/cart/items", {
    method: "POST",
    userId,
    body: { productId, quantity },
  });
  if (response.status !== 200) {
    throw new Error(`Could not add to cart: ${response.status} ${JSON.stringify(response.body)}`);
  }
  return response.body;
}

export async function checkout(
  context: TestApplication,
  userId: string,
  options: { discountCode?: string | null; idempotencyKey?: string } = {},
): Promise<ApiResponse> {
  const headers: Record<string, string> = {};
  if (options.idempotencyKey) headers["idempotency-key"] = options.idempotencyKey;
  return api(context.url, "/checkout", {
    method: "POST",
    userId,
    headers,
    body: { discountCode: options.discountCode ?? null },
  });
}

export function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
