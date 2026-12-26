import type { InMemoryStore } from "../store.ts";
import type { AuditLogCollector } from "../collectors/auditLog.ts";
import type { DomainEventBus } from "../collectors/eventBus.ts";
import type { MetricsCollector } from "../collectors/metricsCollector.ts";
import type { ProductSearchIndex } from "../processors/searchIndex.ts";
import type { WebhookProcessor } from "../processors/webhookProcessor.ts";
import { nowIso, roundCurrency } from "../utils.ts";

export type CheckStatus = "pass" | "warn" | "fail";

export interface DiagnosticCheck {
  name: string;
  status: CheckStatus;
  summary: string;
  details: Record<string, unknown>;
}

export interface DiagnosticsReport {
  status: "healthy" | "degraded" | "unhealthy";
  checkedAt: string;
  runtime: {
    nodeVersion: string;
    platform: string;
    uptimeSeconds: number;
    memoryRssMb: number;
    heapUsedMb: number;
  };
  storeCounts: {
    users: number;
    categories: number;
    products: number;
    carts: number;
    discounts: number;
    reservations: number;
    orders: number;
    payments: number;
    refunds: number;
  };
  checks: DiagnosticCheck[];
}

export class HealthDiagnostics {
  private readonly store: InMemoryStore;
  private readonly auditLog: AuditLogCollector;
  private readonly eventBus: DomainEventBus;
  private readonly metrics: MetricsCollector;
  private readonly webhooks: WebhookProcessor;
  private readonly searchIndex: ProductSearchIndex;
  private readonly now: () => Date;

  constructor(
    deps: {
      store: InMemoryStore;
      auditLog: AuditLogCollector;
      eventBus: DomainEventBus;
      metrics: MetricsCollector;
      webhooks: WebhookProcessor;
      searchIndex: ProductSearchIndex;
    },
    options: { now?: () => Date } = {},
  ) {
    this.store = deps.store;
    this.auditLog = deps.auditLog;
    this.eventBus = deps.eventBus;
    this.metrics = deps.metrics;
    this.webhooks = deps.webhooks;
    this.searchIndex = deps.searchIndex;
    this.now = options.now ?? (() => new Date());
  }

  run(): DiagnosticsReport {
    const checks: DiagnosticCheck[] = [
      this.checkInventoryIntegrity(),
      this.checkOrderRefundConsistency(),
      this.checkReservationBacklog(),
      this.checkAuditChain(),
      this.checkWebhookQueue(),
      this.checkEventBusHealth(),
      this.checkSearchIndexCoverage(),
    ];

    let status: DiagnosticsReport["status"] = "healthy";
    if (checks.some((check) => check.status === "fail")) {
      status = "unhealthy";
    } else if (checks.some((check) => check.status === "warn")) {
      status = "degraded";
    }

    const mem = process.memoryUsage();
    const metricsSnap = this.metrics.snapshot();

    return {
      status,
      checkedAt: nowIso(this.now()),
      runtime: {
        nodeVersion: process.version,
        platform: process.platform,
        uptimeSeconds: metricsSnap.uptimeSeconds,
        memoryRssMb: Number((mem.rss / (1024 * 1024)).toFixed(2)),
        heapUsedMb: Number((mem.heapUsed / (1024 * 1024)).toFixed(2)),
      },
      storeCounts: {
        users: this.store.users.size,
        categories: this.store.categories.size,
        products: this.store.products.size,
        carts: this.store.carts.size,
        discounts: this.store.discounts.size,
        reservations: this.store.reservations.size,
        orders: this.store.orders.size,
        payments: this.store.payments.size,
        refunds: this.store.refunds.size,
      },
      checks,
    };
  }

  private checkInventoryIntegrity(): DiagnosticCheck {
    const anomalies: Array<{ productId: string; stockOnHand: number; reserved: number }> = [];
    let outOfStock = 0;

    for (const product of this.store.products.values()) {
      if (product.stockOnHand < 0 || product.reserved < 0 || product.reserved > product.stockOnHand) {
        anomalies.push({
          productId: product.id,
          stockOnHand: product.stockOnHand,
          reserved: product.reserved,
        });
      }
      if (product.stockOnHand - product.reserved <= 0) {
        outOfStock += 1;
      }
    }

    if (anomalies.length > 0) {
      return {
        name: "inventory_integrity",
        status: "fail",
        summary: `${anomalies.length} product(s) have invalid stock/reserved bounds`,
        details: { anomalyCount: anomalies.length, anomalies: anomalies.slice(0, 10) },
      };
    }

    return {
      name: "inventory_integrity",
      status: outOfStock > 0 ? "warn" : "pass",
      summary:
        outOfStock > 0
          ? `All stock bounds valid; ${outOfStock} SKU(s) currently out of stock`
          : "All product stock and reservation bounds are valid",
      details: { totalProducts: this.store.products.size, outOfStock },
    };
  }

  private checkOrderRefundConsistency(): DiagnosticCheck {
    const overRefunded: Array<{ orderId: string; total: number; refundedTotal: number }> = [];
    const driftOrders: Array<{ orderId: string; recorded: number; summed: number }> = [];

    const summedByOrder = new Map<string, number>();
    for (const refund of this.store.refunds.values()) {
      if (refund.status !== "succeeded") continue;
      summedByOrder.set(
        refund.orderId,
        roundCurrency((summedByOrder.get(refund.orderId) ?? 0) + refund.amount),
      );
    }

    for (const order of this.store.orders.values()) {
      if (order.refundedTotal > order.total + 0.001) {
        overRefunded.push({
          orderId: order.id,
          total: order.total,
          refundedTotal: order.refundedTotal,
        });
      }
      const summed = summedByOrder.get(order.id) ?? 0;
      if (Math.abs(order.refundedTotal - summed) > 0.005) {
        driftOrders.push({ orderId: order.id, recorded: order.refundedTotal, summed });
      }
    }

    if (overRefunded.length > 0 || driftOrders.length > 0) {
      return {
        name: "order_refund_consistency",
        status: "fail",
        summary: "Order refund ledger inconsistency detected",
        details: { overRefunded, driftOrders },
      };
    }

    return {
      name: "order_refund_consistency",
      status: "pass",
      summary: `Verified ${this.store.orders.size} order(s) and ${this.store.refunds.size} refund(s)`,
      details: { ordersChecked: this.store.orders.size, refundsChecked: this.store.refunds.size },
    };
  }

  private checkReservationBacklog(): DiagnosticCheck {
    const nowMs = this.now().getTime();
    let heldCount = 0;
    let expiredHeldCount = 0;

    for (const reservation of this.store.reservations.values()) {
      if (reservation.status !== "held") continue;
      heldCount += 1;
      if (Date.parse(reservation.expiresAt) <= nowMs) {
        expiredHeldCount += 1;
      }
    }

    return {
      name: "reservation_backlog",
      status: expiredHeldCount > 0 ? "warn" : "pass",
      summary:
        expiredHeldCount > 0
          ? `${expiredHeldCount} expired held reservation(s) awaiting expiry sweep`
          : `${heldCount} active held reservation(s), none overdue`,
      details: { heldCount, expiredHeldCount },
    };
  }

  private checkAuditChain(): DiagnosticCheck {
    const verification = this.auditLog.verifyChain();
    return {
      name: "audit_hash_chain",
      status: verification.valid ? "pass" : "fail",
      summary: verification.valid
        ? `Audit hash chain verified across ${verification.checkedEntries} entry(ies)`
        : `Audit hash chain broken at sequence ${verification.brokenAtSequence}`,
      details: { ...verification },
    };
  }

  private checkWebhookQueue(): DiagnosticCheck {
    const summary = this.webhooks.summary();
    const status: CheckStatus =
      summary.queue.deadLetter > 0 ? "warn" : "pass";
    return {
      name: "webhook_queue",
      status,
      summary:
        summary.queue.deadLetter > 0
          ? `${summary.queue.deadLetter} dead-letter webhook delivery(ies) require attention`
          : `${summary.subscriptions.length} subscription(s), ${summary.queue.pending} pending, ${summary.queue.delivered} delivered`,
      details: {
        subscriptions: summary.subscriptions.length,
        ...summary.queue,
      },
    };
  }

  private checkEventBusHealth(): DiagnosticCheck {
    const stats = this.eventBus.getStats();
    return {
      name: "event_bus",
      status: stats.deadLetterCount > 0 ? "warn" : "pass",
      summary: `${stats.publishedTotal} event(s) published, ${stats.deadLetterCount} subscriber failure(s)`,
      details: {
        publishedTotal: stats.publishedTotal,
        subscriberCount: stats.subscribers.length,
        deadLetterCount: stats.deadLetterCount,
      },
    };
  }

  private checkSearchIndexCoverage(): DiagnosticCheck {
    const stats = this.searchIndex.stats();
    const storeCount = this.store.products.size;
    const synced = stats.indexedProducts === storeCount;
    return {
      name: "search_index_coverage",
      status: synced ? "pass" : "warn",
      summary: synced
        ? `Search index covers all ${storeCount} catalogue product(s)`
        : `Search index has ${stats.indexedProducts} product(s) vs ${storeCount} in catalogue`,
      details: {
        ...stats,
        catalogueProducts: storeCount,
      },
    };
  }
}
