import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { DiscountKind, RefundItemRequest, User } from "./types.ts";
import type { UserService } from "./users.ts";
import type { CatalogueService } from "./catalogue.ts";
import type { CartService } from "./cart.ts";
import type { DiscountService } from "./discounts.ts";
import type { InventoryService } from "./inventory.ts";
import type { OrderService } from "./orders.ts";
import type { PaymentService } from "./payments.ts";
import type { RefundService } from "./refunds.ts";
import type { CheckoutService } from "./checkout.ts";
import type { DomainEventBus, DomainEventType } from "./collectors/eventBus.ts";
import type { MetricsCollector } from "./collectors/metricsCollector.ts";
import type { AuditLogCollector, AuditSeverity } from "./collectors/auditLog.ts";
import type { InventorySnapshotCollector } from "./collectors/snapshotCollector.ts";
import type { AnalyticsProcessor } from "./processors/analyticsProcessor.ts";
import { verifyWebhookSignature, type WebhookProcessor } from "./processors/webhookProcessor.ts";
import type { ShippingProcessor, ShippingQuoteItem } from "./processors/shippingProcessor.ts";
import type { ProductSearchIndex } from "./processors/searchIndex.ts";
import type { HealthDiagnostics } from "./dashboard/healthDiagnostics.ts";
import { renderAdminDashboardHtml } from "./dashboard/dashboardHtml.ts";
import {
  exportOrdersCsv,
  exportOrdersNdjson,
  exportProductsCsv,
} from "./dashboard/csvExporter.ts";
import { isAppError, UnauthorizedError, ValidationError } from "./errors.ts";
import { parsePage } from "./utils.ts";

export interface HttpContext {
  users: UserService;
  catalogue: CatalogueService;
  carts: CartService;
  discounts: DiscountService;
  inventory: InventoryService;
  orders: OrderService;
  payments: PaymentService;
  refunds: RefundService;
  checkout: CheckoutService;
  eventBus: DomainEventBus;
  metrics: MetricsCollector;
  auditLog: AuditLogCollector;
  snapshots: InventorySnapshotCollector;
  analytics: AnalyticsProcessor;
  webhooks: WebhookProcessor;
  shipping: ShippingProcessor;
  searchIndex: ProductSearchIndex;
  diagnostics: HealthDiagnostics;
  adminKey: string;
}

interface JsonObject {
  [key: string]: unknown;
}

function sendJson(response: ServerResponse, status: number, payload: unknown): number {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
  });
  response.end(body);
  return status;
}

function sendText(
  response: ServerResponse,
  status: number,
  body: string,
  contentType: string,
  extraHeaders: Record<string, string> = {},
): number {
  response.writeHead(status, {
    "content-type": contentType,
    "content-length": Buffer.byteLength(body),
    ...extraHeaders,
  });
  response.end(body);
  return status;
}

function sendError(response: ServerResponse, status: number, code: string, message: string): number {
  return sendJson(response, status, { error: { code, message } });
}

async function readJson(request: IncomingMessage): Promise<JsonObject> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > 1_000_000) throw new ValidationError("Request body is too large");
    chunks.push(buffer);
  }
  if (chunks.length === 0) return {};
  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw.trim()) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new ValidationError("Request body must be a JSON object");
    }
    return parsed as JsonObject;
  } catch (error) {
    if (error instanceof ValidationError) throw error;
    throw new ValidationError("Request body must contain valid JSON");
  }
}

function requireString(body: JsonObject, field: string): string {
  const value = body[field];
  if (typeof value !== "string" || !value.trim()) {
    throw new ValidationError(`${field} must be a non-empty string`);
  }
  return value;
}

function optionalString(body: JsonObject, field: string): string | undefined {
  const value = body[field];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new ValidationError(`${field} must be a string`);
  return value;
}

function requireNumber(body: JsonObject, field: string): number {
  const value = body[field];
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new ValidationError(`${field} must be a number`);
  }
  return value;
}

function requireDiscountKind(value: unknown): DiscountKind {
  if (value !== "percentage" && value !== "fixed") {
    throw new ValidationError("kind must be percentage or fixed");
  }
  return value;
}

function parseOptionalNumber(raw: string | null): number | undefined {
  if (raw === null || raw.trim() === "") return undefined;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function requireUser(request: IncomingMessage, context: HttpContext): Promise<User> {
  const header = request.headers["x-user-id"];
  const id = Array.isArray(header) ? header[0] : header;
  if (!id) throw new UnauthorizedError();
  return context.users.getUser(id);
}

function requireAdmin(request: IncomingMessage, context: HttpContext): void {
  const header = request.headers["x-admin-key"];
  const key = Array.isArray(header) ? header[0] : header;
  if (!key || key !== context.adminKey) {
    throw new UnauthorizedError("A valid admin key is required");
  }
}

function headerValue(request: IncomingMessage, name: string): string | undefined {
  const value = request.headers[name];
  if (Array.isArray(value)) return value[0];
  return value;
}

export function createHttpServer(context: HttpContext): Server {
  return createServer((request, response) => {
    void handleRequest(request, response, context);
  });
}

async function handleRequest(
  request: IncomingMessage,
  response: ServerResponse,
  context: HttpContext,
): Promise<void> {
  const startedAt = performance.now();
  const method = request.method ?? "GET";
  const url = new URL(request.url ?? "/", "http://localhost");
  let statusCode = 500;

  try {
    const parts = url.pathname.split("/").filter(Boolean);
    const query = url.searchParams;

    if (method === "GET" && parts.length === 1 && parts[0] === "health") {
      const diagnostics = context.diagnostics.run();
      const healthStatus =
        diagnostics.status === "healthy" ? "ok" : diagnostics.status === "degraded" ? "degraded" : "error";
      if (query.get("detail") === "1" || query.get("detail") === "true") {
        statusCode = sendJson(response, 200, {
          status: healthStatus,
          diagnostics,
        });
      } else {
        statusCode = sendJson(response, 200, { status: healthStatus });
      }
      return;
    }

    if (method === "POST" && parts.length === 1 && parts[0] === "users") {
      const body = await readJson(request);
      const user = await context.users.createUser(
        requireString(body, "name"),
        requireString(body, "email"),
      );
      context.eventBus.publish("user.created", {
        actor: user.id,
        resourceType: "user",
        resourceId: user.id,
        payload: { email: user.email, name: user.name },
      });
      statusCode = sendJson(response, 201, user);
      return;
    }

    if (method === "GET" && parts.length === 2 && parts[0] === "users" && parts[1] === "me") {
      const user = await requireUser(request, context);
      statusCode = sendJson(response, 200, user);
      return;
    }

    if (method === "GET" && parts.length === 1 && parts[0] === "categories") {
      statusCode = sendJson(response, 200, { items: await context.catalogue.listCategories() });
      return;
    }

    if (method === "POST" && parts.length === 2 && parts[0] === "admin" && parts[1] === "categories") {
      requireAdmin(request, context);
      const body = await readJson(request);
      const category = await context.catalogue.createCategory(requireString(body, "name"));
      context.eventBus.publish("category.created", {
        actor: "admin",
        resourceType: "category",
        resourceId: category.id,
        payload: { name: category.name, slug: category.slug },
      });
      statusCode = sendJson(response, 201, category);
      return;
    }

    if (method === "GET" && parts.length === 1 && parts[0] === "products") {
      const sort = query.get("sort");
      const result = await context.catalogue.listProducts({
        page: parsePage(query.get("page"), 1, 10_000),
        limit: parsePage(query.get("limit"), 10, 50),
        category: query.get("category") ?? undefined,
        search: query.get("q") ?? query.get("search") ?? undefined,
        sort:
          sort === "price_asc" || sort === "price_desc" || sort === "name" || sort === "newest"
            ? sort
            : "newest",
      });
      statusCode = sendJson(response, 200, result);
      return;
    }

    if (method === "GET" && parts.length === 1 && parts[0] === "search") {
      const sort = query.get("sort");
      const inStockRaw = query.get("inStock");
      const result = context.searchIndex.search({
        q: query.get("q") ?? undefined,
        category: query.get("category") ?? undefined,
        inStock: inStockRaw === "true" || inStockRaw === "1",
        minPrice: parseOptionalNumber(query.get("minPrice")),
        maxPrice: parseOptionalNumber(query.get("maxPrice")),
        page: parsePage(query.get("page"), 1, 10_000),
        limit: parsePage(query.get("limit"), 10, 50),
        sort:
          sort === "relevance" ||
          sort === "price_asc" ||
          sort === "price_desc" ||
          sort === "name" ||
          sort === "newest"
            ? sort
            : undefined,
      });
      statusCode = sendJson(response, 200, result);
      return;
    }

    if (method === "GET" && parts.length === 2 && parts[0] === "products") {
      statusCode = sendJson(response, 200, await context.catalogue.getProduct(parts[1]));
      return;
    }

    if (method === "POST" && parts.length === 2 && parts[0] === "shipping" && parts[1] === "quote") {
      const body = await readJson(request);
      const destination = body.destination;
      if (!destination || typeof destination !== "object" || Array.isArray(destination)) {
        throw new ValidationError("destination object is required");
      }
      const destObj = destination as JsonObject;
      let items: ShippingQuoteItem[];
      let subtotal: number | undefined =
        typeof body.subtotal === "number" ? body.subtotal : undefined;

      if (Array.isArray(body.items)) {
        items = body.items.map((candidate) => {
          if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
            throw new ValidationError("Each shipping item must be an object");
          }
          const entry = candidate as JsonObject;
          return {
            productId: requireString(entry, "productId"),
            quantity: requireNumber(entry, "quantity"),
          };
        });
      } else {
        const user = await requireUser(request, context);
        const cart = await context.carts.getCart(user.id);
        items = cart.items.map((item) => ({ productId: item.productId, quantity: item.quantity }));
        if (subtotal === undefined) subtotal = cart.subtotal;
      }

      const quote = await context.shipping.quote({
        destination: {
          country: requireString(destObj, "country"),
          region: optionalString(destObj, "region"),
          postalCode: optionalString(destObj, "postalCode"),
        },
        items,
        subtotal,
      });
      statusCode = sendJson(response, 200, quote);
      return;
    }

    if (method === "POST" && parts.length === 2 && parts[0] === "admin" && parts[1] === "products") {
      requireAdmin(request, context);
      const body = await readJson(request);
      const categoryId =
        body.categoryId === null || body.categoryId === undefined
          ? null
          : requireString(body, "categoryId");
      const product = await context.catalogue.createProduct({
        name: requireString(body, "name"),
        description: optionalString(body, "description") ?? "",
        price: requireNumber(body, "price"),
        categoryId,
        stockOnHand: requireNumber(body, "stockOnHand"),
      });
      context.eventBus.publish("product.created", {
        actor: "admin",
        resourceType: "product",
        resourceId: product.id,
        payload: { name: product.name, price: product.price, stockOnHand: product.stockOnHand },
      });
      statusCode = sendJson(response, 201, product);
      return;
    }

    if (method === "PATCH" && parts.length === 3 && parts[0] === "admin" && parts[1] === "products") {
      requireAdmin(request, context);
      const body = await readJson(request);
      const product = await context.catalogue.updateProduct(parts[2], {
        ...(body.name !== undefined ? { name: requireString(body, "name") } : {}),
        ...(body.description !== undefined
          ? { description: optionalString(body, "description") ?? "" }
          : {}),
        ...(body.price !== undefined ? { price: requireNumber(body, "price") } : {}),
        ...(body.categoryId !== undefined
          ? { categoryId: body.categoryId === null ? null : requireString(body, "categoryId") }
          : {}),
        ...(body.stockOnHand !== undefined
          ? { stockOnHand: requireNumber(body, "stockOnHand") }
          : {}),
      });
      context.eventBus.publish("product.updated", {
        actor: "admin",
        resourceType: "product",
        resourceId: product.id,
        payload: { price: product.price, stockOnHand: product.stockOnHand },
      });
      statusCode = sendJson(response, 200, product);
      return;
    }

    if (method === "POST" && parts.length === 2 && parts[0] === "admin" && parts[1] === "discounts") {
      requireAdmin(request, context);
      const body = await readJson(request);
      const discount = await context.discounts.create({
        code: requireString(body, "code"),
        kind: requireDiscountKind(body.kind),
        value: requireNumber(body, "value"),
        minSubtotal: body.minSubtotal === undefined ? 0 : requireNumber(body, "minSubtotal"),
        expiresAt:
          body.expiresAt === null || body.expiresAt === undefined
            ? null
            : requireString(body, "expiresAt"),
        maxUses:
          body.maxUses === null || body.maxUses === undefined
            ? null
            : requireNumber(body, "maxUses"),
        active: body.active === undefined ? true : body.active === true,
      });
      context.eventBus.publish("discount.created", {
        actor: "admin",
        resourceType: "discount",
        resourceId: discount.code,
        payload: { kind: discount.kind, value: discount.value, maxUses: discount.maxUses },
      });
      statusCode = sendJson(response, 201, discount);
      return;
    }

    if (method === "POST" && parts.length === 2 && parts[0] === "discounts" && parts[1] === "validate") {
      const body = await readJson(request);
      const discount = await context.discounts.validate(
        requireString(body, "code"),
        requireNumber(body, "subtotal"),
      );
      statusCode = sendJson(response, 200, { valid: true, discount });
      return;
    }

    if (method === "GET" && parts.length === 1 && parts[0] === "cart") {
      const user = await requireUser(request, context);
      statusCode = sendJson(response, 200, await context.carts.getCart(user.id));
      return;
    }

    if (method === "POST" && parts.length === 2 && parts[0] === "cart" && parts[1] === "items") {
      const user = await requireUser(request, context);
      const body = await readJson(request);
      const cart = await context.carts.addItem(
        user.id,
        requireString(body, "productId"),
        requireNumber(body, "quantity"),
      );
      statusCode = sendJson(response, 200, cart);
      return;
    }

    if (method === "PATCH" && parts.length === 3 && parts[0] === "cart" && parts[1] === "items") {
      const user = await requireUser(request, context);
      const body = await readJson(request);
      const cart = await context.carts.updateQuantity(
        user.id,
        parts[2],
        requireNumber(body, "quantity"),
      );
      statusCode = sendJson(response, 200, cart);
      return;
    }

    if (method === "DELETE" && parts.length === 3 && parts[0] === "cart" && parts[1] === "items") {
      const user = await requireUser(request, context);
      statusCode = sendJson(response, 200, await context.carts.removeItem(user.id, parts[2]));
      return;
    }

    if (method === "DELETE" && parts.length === 1 && parts[0] === "cart") {
      const user = await requireUser(request, context);
      await context.carts.clear(user.id);
      statusCode = sendJson(response, 200, await context.carts.getCart(user.id));
      return;
    }

    if (method === "POST" && parts.length === 1 && parts[0] === "checkout") {
      const user = await requireUser(request, context);
      const body = await readJson(request);
      const idempotencyKey = headerValue(request, "idempotency-key");
      const result = await context.checkout.checkout(user.id, {
        discountCode: optionalString(body, "discountCode") ?? null,
        idempotencyKey,
      });
      context.eventBus.publish("order.created", {
        actor: user.id,
        resourceType: "order",
        resourceId: result.order.id,
        payload: {
          orderId: result.order.id,
          paymentId: result.payment.id,
          total: result.order.total,
          discountCode: result.order.discountCode,
          itemCount: result.order.items.reduce((acc, item) => acc + item.quantity, 0),
        },
      });
      context.eventBus.publish("payment.authorized", {
        actor: user.id,
        resourceType: "payment",
        resourceId: result.payment.id,
        payload: { orderId: result.order.id, amount: result.payment.amount },
      });
      statusCode = sendJson(response, 201, result);
      return;
    }

    if (method === "GET" && parts.length === 1 && parts[0] === "orders") {
      const user = await requireUser(request, context);
      statusCode = sendJson(response, 200, { items: await context.orders.listOrders(user.id) });
      return;
    }

    if (method === "GET" && parts.length === 2 && parts[0] === "orders") {
      const user = await requireUser(request, context);
      statusCode = sendJson(response, 200, await context.orders.getOrder(parts[1], user.id));
      return;
    }

    if (method === "POST" && parts.length === 3 && parts[0] === "orders" && parts[2] === "cancel") {
      const user = await requireUser(request, context);
      const cancelled = await context.orders.cancelOrder(parts[1], user.id);
      context.eventBus.publish("order.cancelled", {
        actor: user.id,
        resourceType: "order",
        resourceId: cancelled.id,
        payload: { orderId: cancelled.id, total: cancelled.total },
      });
      statusCode = sendJson(response, 200, cancelled);
      return;
    }

    if (method === "POST" && parts.length === 3 && parts[0] === "orders" && parts[2] === "refunds") {
      const user = await requireUser(request, context);
      await context.orders.getOrder(parts[1], user.id);
      const body = await readJson(request);
      const paymentId = optionalString(body, "paymentId");
      let refund;
      if (Array.isArray(body.items)) {
        const items: RefundItemRequest[] = body.items.map((candidate) => {
          if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
            throw new ValidationError("Each refund item must be an object");
          }
          const entry = candidate as JsonObject;
          return {
            productId: requireString(entry, "productId"),
            quantity: requireNumber(entry, "quantity"),
          };
        });
        refund = await context.refunds.createItemRefund(parts[1], user.id, items, paymentId);
      } else {
        refund = await context.refunds.createRefund(
          parts[1],
          user.id,
          requireNumber(body, "amount"),
          paymentId,
        );
      }
      context.eventBus.publish("refund.created", {
        actor: user.id,
        resourceType: "refund",
        resourceId: refund.id,
        payload: {
          orderId: refund.orderId,
          paymentId: refund.paymentId,
          amount: refund.amount,
        },
      });
      statusCode = sendJson(response, 201, refund);
      return;
    }

    if (method === "GET" && parts.length === 3 && parts[0] === "orders" && parts[2] === "refunds") {
      const user = await requireUser(request, context);
      statusCode = sendJson(response, 200, {
        items: await context.refunds.listRefunds(parts[1], user.id),
      });
      return;
    }

    if (
      method === "POST" &&
      parts.length === 4 &&
      parts[0] === "orders" &&
      parts[2] === "payments" &&
      parts[3] === "retry"
    ) {
      const user = await requireUser(request, context);
      await context.orders.getOrder(parts[1], user.id);
      const body = await readJson(request);
      const payment = await context.payments.retryPayment(
        parts[1],
        user.id,
        requireNumber(body, "amount"),
      );
      context.eventBus.publish("payment.retried", {
        actor: user.id,
        resourceType: "payment",
        resourceId: payment.id,
        payload: { orderId: payment.orderId, amount: payment.amount },
      });
      statusCode = sendJson(response, 201, payment);
      return;
    }

    if (method === "GET" && parts.length === 2 && parts[0] === "payments") {
      const user = await requireUser(request, context);
      statusCode = sendJson(response, 200, await context.payments.getPayment(parts[1], user.id));
      return;
    }

    if (
      method === "POST" &&
      parts.length === 4 &&
      parts[0] === "admin" &&
      parts[1] === "orders" &&
      parts[3] === "fulfill"
    ) {
      requireAdmin(request, context);
      const fulfilled = await context.orders.fulfillOrder(parts[2]);
      context.eventBus.publish("order.fulfilled", {
        actor: "admin",
        resourceType: "order",
        resourceId: fulfilled.id,
        payload: { orderId: fulfilled.id, userId: fulfilled.userId },
      });
      statusCode = sendJson(response, 200, fulfilled);
      return;
    }

    // Admin Operations & Observability Endpoints
    if (method === "GET" && parts.length === 2 && parts[0] === "admin" && parts[1] === "dashboard") {
      requireAdmin(request, context);
      const [analytics, inventorySnapshot, recentOrders] = await Promise.all([
        context.analytics.generateReport(),
        context.snapshots.capture("admin"),
        context.orders.listAllOrders(),
      ]);
      const html = renderAdminDashboardHtml({
        metrics: context.metrics.snapshot(),
        analytics,
        inventorySnapshot,
        diagnostics: context.diagnostics.run(),
        webhooks: context.webhooks.summary(),
        recentOrders: recentOrders.slice(0, 12),
        recentAudit: context.auditLog.query({ limit: 12 }).items,
      });
      statusCode = sendText(response, 200, html, "text/html; charset=utf-8");
      return;
    }

    if (method === "GET" && parts.length === 2 && parts[0] === "admin" && parts[1] === "metrics") {
      requireAdmin(request, context);
      if (query.get("format") === "prometheus") {
        statusCode = sendText(
          response,
          200,
          context.metrics.toPrometheusText(),
          "text/plain; version=0.0.4; charset=utf-8",
        );
      } else {
        statusCode = sendJson(response, 200, context.metrics.snapshot());
      }
      return;
    }

    if (method === "GET" && parts.length === 2 && parts[0] === "admin" && parts[1] === "analytics") {
      requireAdmin(request, context);
      const granularity = query.get("granularity") === "day" ? "day" : "hour";
      const report = await context.analytics.generateReport({
        since: query.get("since") ?? undefined,
        until: query.get("until") ?? undefined,
        granularity,
        topN: parsePage(query.get("topN"), 10, 50),
      });
      statusCode = sendJson(response, 200, report);
      return;
    }

    if (method === "GET" && parts.length === 2 && parts[0] === "admin" && parts[1] === "audit") {
      requireAdmin(request, context);
      const severityRaw = query.get("severity");
      const severity: AuditSeverity | undefined =
        severityRaw === "info" || severityRaw === "warn" || severityRaw === "security"
          ? severityRaw
          : undefined;
      const result = context.auditLog.query({
        actor: query.get("actor") ?? undefined,
        action: query.get("action") ?? undefined,
        resourceType: query.get("resourceType") ?? undefined,
        resourceId: query.get("resourceId") ?? undefined,
        severity,
        since: query.get("since") ?? undefined,
        until: query.get("until") ?? undefined,
        page: parsePage(query.get("page"), 1, 10_000),
        limit: parsePage(query.get("limit"), 50, 200),
      });
      statusCode = sendJson(response, 200, result);
      return;
    }

    if (method === "GET" && parts.length === 2 && parts[0] === "admin" && parts[1] === "snapshots") {
      requireAdmin(request, context);
      const items = context.snapshots.list(parsePage(query.get("limit"), 20, 100));
      const delta = context.snapshots.computeDelta();
      statusCode = sendJson(response, 200, { items, delta });
      return;
    }

    if (method === "POST" && parts.length === 2 && parts[0] === "admin" && parts[1] === "snapshots") {
      requireAdmin(request, context);
      const snapshot = await context.snapshots.capture("admin");
      const delta = context.snapshots.computeDelta();
      statusCode = sendJson(response, 201, { snapshot, delta });
      return;
    }

    if (method === "GET" && parts.length === 2 && parts[0] === "admin" && parts[1] === "webhooks") {
      requireAdmin(request, context);
      statusCode = sendJson(response, 200, context.webhooks.summary());
      return;
    }

    if (method === "POST" && parts.length === 2 && parts[0] === "admin" && parts[1] === "webhooks") {
      requireAdmin(request, context);
      const body = await readJson(request);
      if (!Array.isArray(body.events) || body.events.some((ev) => typeof ev !== "string")) {
        throw new ValidationError("events must be an array of event names");
      }
      const subscription = context.webhooks.registerSubscription({
        url: requireString(body, "url"),
        events: body.events as Array<DomainEventType | "*">,
        secret: optionalString(body, "secret"),
        maxAttempts: body.maxAttempts === undefined ? undefined : requireNumber(body, "maxAttempts"),
        active: body.active === undefined ? true : body.active === true,
      });
      statusCode = sendJson(response, 201, subscription);
      return;
    }

    if (
      method === "POST" &&
      parts.length === 3 &&
      parts[0] === "admin" &&
      parts[1] === "webhooks" &&
      parts[2] === "dispatch"
    ) {
      requireAdmin(request, context);
      const body = await readJson(request);
      const result = await context.webhooks.dispatchPending({
        forceDue: body.forceDue === true,
      });
      statusCode = sendJson(response, 200, result);
      return;
    }

    if (
      method === "POST" &&
      parts.length === 3 &&
      parts[0] === "admin" &&
      parts[1] === "webhooks" &&
      parts[2] === "verify"
    ) {
      requireAdmin(request, context);
      const body = await readJson(request);
      const result = verifyWebhookSignature(
        requireString(body, "secret"),
        requireString(body, "signature"),
        requireString(body, "payload"),
        {
          toleranceSec:
            body.toleranceSec === undefined ? undefined : requireNumber(body, "toleranceSec"),
        },
      );
      statusCode = sendJson(response, 200, result);
      return;
    }

    if (
      method === "GET" &&
      parts.length === 3 &&
      parts[0] === "admin" &&
      parts[1] === "export" &&
      parts[2] === "orders.csv"
    ) {
      requireAdmin(request, context);
      const orders = await context.orders.listAllOrders();
      const csv = exportOrdersCsv(orders, { includeBom: query.get("bom") === "1" });
      statusCode = sendText(response, 200, csv, "text/csv; charset=utf-8", {
        "content-disposition": 'attachment; filename="orders.csv"',
      });
      return;
    }

    if (
      method === "GET" &&
      parts.length === 3 &&
      parts[0] === "admin" &&
      parts[1] === "export" &&
      parts[2] === "orders.ndjson"
    ) {
      requireAdmin(request, context);
      const orders = await context.orders.listAllOrders();
      const ndjson = exportOrdersNdjson(orders);
      statusCode = sendText(response, 200, ndjson, "application/x-ndjson; charset=utf-8");
      return;
    }

    if (
      method === "GET" &&
      parts.length === 3 &&
      parts[0] === "admin" &&
      parts[1] === "export" &&
      parts[2] === "products.csv"
    ) {
      requireAdmin(request, context);
      const [productsPage, categories] = await Promise.all([
        context.catalogue.listProducts({ page: 1, limit: 50 }),
        context.catalogue.listCategories(),
      ]);
      const categoryNames = new Map<string, string>(
        categories.map((category) => [category.id, category.name]),
      );
      const csv = exportProductsCsv(productsPage.items, categoryNames);
      statusCode = sendText(response, 200, csv, "text/csv; charset=utf-8", {
        "content-disposition": 'attachment; filename="products.csv"',
      });
      return;
    }

    if (method === "GET" && parts.length === 2 && parts[0] === "admin" && parts[1] === "diagnostics") {
      requireAdmin(request, context);
      statusCode = sendJson(response, 200, context.diagnostics.run());
      return;
    }

    statusCode = sendError(response, 404, "ROUTE_NOT_FOUND", "Route not found");
  } catch (error) {
    if (isAppError(error)) {
      statusCode = sendError(response, error.status, error.code, error.message);
      return;
    }
    if (error instanceof TypeError) {
      statusCode = sendError(response, 400, "VALIDATION_ERROR", error.message);
      return;
    }
    statusCode = sendError(response, 500, "INTERNAL_ERROR", "Internal server error");
  } finally {
    context.metrics.recordHttp({
      method,
      route: url.pathname,
      status: statusCode,
      durationMs: performance.now() - startedAt,
    });
  }
}
