import type { DomainEvent, DomainEventBus } from "./eventBus.ts";
import { nowIso, roundCurrency } from "../utils.ts";

export interface HttpObservation {
  method: string;
  route: string;
  status: number;
  durationMs: number;
  timestampMs?: number;
}

export interface LatencySummary {
  count: number;
  minMs: number;
  maxMs: number;
  meanMs: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
}

export interface RouteMetrics {
  route: string;
  method: string;
  requests: number;
  errors4xx: number;
  errors5xx: number;
  errorRate: number;
  latency: LatencySummary;
}

export interface MinuteBucket {
  bucketStartIso: string;
  requests: number;
  errors: number;
  orders: number;
  revenue: number;
  refunds: number;
  refundAmount: number;
}

export interface MetricsSnapshot {
  generatedAt: string;
  uptimeSeconds: number;
  http: {
    totalRequests: number;
    statusClasses: {
      "2xx": number;
      "3xx": number;
      "4xx": number;
      "5xx": number;
    };
    errorRate: number;
    latency: LatencySummary;
    routes: RouteMetrics[];
  };
  commerce: {
    usersRegistered: number;
    ordersCreated: number;
    ordersCancelled: number;
    ordersFulfilled: number;
    paymentsAuthorized: number;
    paymentsRetried: number;
    refundsIssued: number;
    grossRevenue: number;
    refundedVolume: number;
    netRevenue: number;
    reservationsExpired: number;
  };
  series: MinuteBucket[];
}

interface RouteAccumulator {
  method: string;
  route: string;
  requests: number;
  errors4xx: number;
  errors5xx: number;
  latencies: number[];
}

interface InternalBucket {
  bucketKey: number;
  requests: number;
  errors: number;
  orders: number;
  revenue: number;
  refunds: number;
  refundAmount: number;
}

const MAX_LATENCY_SAMPLES = 2_000;
const MAX_ROUTE_SAMPLES = 500;
const MAX_BUCKETS = 60;

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const rank = Math.ceil((p / 100) * sorted.length) - 1;
  const index = Math.max(0, Math.min(sorted.length - 1, rank));
  return Number(sorted[index].toFixed(2));
}

function summarizeLatencies(samples: number[]): LatencySummary {
  if (samples.length === 0) {
    return { count: 0, minMs: 0, maxMs: 0, meanMs: 0, p50Ms: 0, p95Ms: 0, p99Ms: 0 };
  }
  const sorted = [...samples].sort((left, right) => left - right);
  const total = sorted.reduce((acc, value) => acc + value, 0);
  return {
    count: sorted.length,
    minMs: Number(sorted[0].toFixed(2)),
    maxMs: Number(sorted[sorted.length - 1].toFixed(2)),
    meanMs: Number((total / sorted.length).toFixed(2)),
    p50Ms: percentile(sorted, 50),
    p95Ms: percentile(sorted, 95),
    p99Ms: percentile(sorted, 99),
  };
}

export function normalizeRoutePath(pathname: string): string {
  const segments = pathname.split("/").filter(Boolean);
  if (segments.length === 0) return "/";
  const normalized = segments.map((segment, index) => {
    if (/^(usr|cat|prd|crt|rsv|grp|ord|pay|ref|whk|snp)_[a-f0-9]+$/i.test(segment)) {
      return ":id";
    }
    if (
      index >= 1 &&
      (segments[index - 1] === "products" ||
        segments[index - 1] === "orders" ||
        segments[index - 1] === "payments" ||
        segments[index - 1] === "items") &&
      segment !== "me" &&
      segment !== "retry" &&
      segment !== "cancel" &&
      segment !== "refunds" &&
      segment !== "fulfill" &&
      segment !== "validate"
    ) {
      return ":id";
    }
    return segment;
  });
  return `/${normalized.join("/")}`;
}

export class MetricsCollector {
  private readonly now: () => Date;
  private readonly startedAtMs: number;
  private readonly globalLatencies: number[] = [];
  private readonly routeStats = new Map<string, RouteAccumulator>();
  private readonly buckets = new Map<number, InternalBucket>();

  private totalRequests = 0;
  private status2xx = 0;
  private status3xx = 0;
  private status4xx = 0;
  private status5xx = 0;

  private usersRegistered = 0;
  private ordersCreated = 0;
  private ordersCancelled = 0;
  private ordersFulfilled = 0;
  private paymentsAuthorized = 0;
  private paymentsRetried = 0;
  private refundsIssued = 0;
  private grossRevenue = 0;
  private refundedVolume = 0;
  private reservationsExpired = 0;

  constructor(options: { now?: () => Date } = {}) {
    this.now = options.now ?? (() => new Date());
    this.startedAtMs = this.now().getTime();
  }

  attachToBus(bus: DomainEventBus): () => void {
    return bus.subscribe("metrics-collector", "*", (event) => {
      this.recordEvent(event);
    });
  }

  recordHttp(observation: HttpObservation): void {
    const durationMs = Math.max(0, Number.isFinite(observation.durationMs) ? observation.durationMs : 0);
    const route = normalizeRoutePath(observation.route);
    const method = observation.method.toUpperCase();
    const key = `${method} ${route}`;

    this.totalRequests += 1;
    if (observation.status >= 200 && observation.status < 300) this.status2xx += 1;
    else if (observation.status >= 300 && observation.status < 400) this.status3xx += 1;
    else if (observation.status >= 400 && observation.status < 500) this.status4xx += 1;
    else if (observation.status >= 500) this.status5xx += 1;

    this.pushBounded(this.globalLatencies, durationMs, MAX_LATENCY_SAMPLES);

    let acc = this.routeStats.get(key);
    if (!acc) {
      acc = {
        method,
        route,
        requests: 0,
        errors4xx: 0,
        errors5xx: 0,
        latencies: [],
      };
      this.routeStats.set(key, acc);
    }
    acc.requests += 1;
    if (observation.status >= 400 && observation.status < 500) acc.errors4xx += 1;
    if (observation.status >= 500) acc.errors5xx += 1;
    this.pushBounded(acc.latencies, durationMs, MAX_ROUTE_SAMPLES);

    const bucket = this.getOrCreateBucket(observation.timestampMs ?? this.now().getTime());
    bucket.requests += 1;
    if (observation.status >= 400) bucket.errors += 1;
  }

  recordEvent(event: DomainEvent): void {
    const ts = Date.parse(event.occurredAt);
    const timestampMs = Number.isNaN(ts) ? this.now().getTime() : ts;
    const bucket = this.getOrCreateBucket(timestampMs);

    switch (event.type) {
      case "user.created":
        this.usersRegistered += 1;
        break;
      case "order.created": {
        this.ordersCreated += 1;
        bucket.orders += 1;
        const total = typeof event.payload.total === "number" ? event.payload.total : 0;
        this.grossRevenue = roundCurrency(this.grossRevenue + total);
        bucket.revenue = roundCurrency(bucket.revenue + total);
        break;
      }
      case "order.cancelled":
        this.ordersCancelled += 1;
        break;
      case "order.fulfilled":
        this.ordersFulfilled += 1;
        break;
      case "payment.authorized":
        this.paymentsAuthorized += 1;
        break;
      case "payment.retried":
        this.paymentsRetried += 1;
        break;
      case "refund.created": {
        this.refundsIssued += 1;
        bucket.refunds += 1;
        const amount = typeof event.payload.amount === "number" ? event.payload.amount : 0;
        this.refundedVolume = roundCurrency(this.refundedVolume + amount);
        bucket.refundAmount = roundCurrency(bucket.refundAmount + amount);
        break;
      }
      case "inventory.expired": {
        const count = typeof event.payload.released === "number" ? event.payload.released : 1;
        this.reservationsExpired += count;
        break;
      }
      default:
        break;
    }
  }

  snapshot(): MetricsSnapshot {
    const nowDate = this.now();
    const uptimeSeconds = Math.max(0, Math.floor((nowDate.getTime() - this.startedAtMs) / 1000));
    const totalErrors = this.status4xx + this.status5xx;
    const errorRate =
      this.totalRequests > 0 ? Number((totalErrors / this.totalRequests).toFixed(4)) : 0;

    const routes: RouteMetrics[] = [...this.routeStats.values()]
      .map((acc) => ({
        route: acc.route,
        method: acc.method,
        requests: acc.requests,
        errors4xx: acc.errors4xx,
        errors5xx: acc.errors5xx,
        errorRate:
          acc.requests > 0
            ? Number(((acc.errors4xx + acc.errors5xx) / acc.requests).toFixed(4))
            : 0,
        latency: summarizeLatencies(acc.latencies),
      }))
      .sort((left, right) => right.requests - left.requests || left.route.localeCompare(right.route));

    const series: MinuteBucket[] = [...this.buckets.values()]
      .sort((left, right) => left.bucketKey - right.bucketKey)
      .map((bucket) => ({
        bucketStartIso: new Date(bucket.bucketKey).toISOString(),
        requests: bucket.requests,
        errors: bucket.errors,
        orders: bucket.orders,
        revenue: bucket.revenue,
        refunds: bucket.refunds,
        refundAmount: bucket.refundAmount,
      }));

    return {
      generatedAt: nowIso(nowDate),
      uptimeSeconds,
      http: {
        totalRequests: this.totalRequests,
        statusClasses: {
          "2xx": this.status2xx,
          "3xx": this.status3xx,
          "4xx": this.status4xx,
          "5xx": this.status5xx,
        },
        errorRate,
        latency: summarizeLatencies(this.globalLatencies),
        routes,
      },
      commerce: {
        usersRegistered: this.usersRegistered,
        ordersCreated: this.ordersCreated,
        ordersCancelled: this.ordersCancelled,
        ordersFulfilled: this.ordersFulfilled,
        paymentsAuthorized: this.paymentsAuthorized,
        paymentsRetried: this.paymentsRetried,
        refundsIssued: this.refundsIssued,
        grossRevenue: this.grossRevenue,
        refundedVolume: this.refundedVolume,
        netRevenue: roundCurrency(Math.max(0, this.grossRevenue - this.refundedVolume)),
        reservationsExpired: this.reservationsExpired,
      },
      series,
    };
  }

  toPrometheusText(): string {
    const snap = this.snapshot();
    const lines: string[] = [
      "# HELP commerce_http_requests_total Total HTTP requests handled.",
      "# TYPE commerce_http_requests_total counter",
      `commerce_http_requests_total{class="2xx"} ${snap.http.statusClasses["2xx"]}`,
      `commerce_http_requests_total{class="3xx"} ${snap.http.statusClasses["3xx"]}`,
      `commerce_http_requests_total{class="4xx"} ${snap.http.statusClasses["4xx"]}`,
      `commerce_http_requests_total{class="5xx"} ${snap.http.statusClasses["5xx"]}`,
      "# HELP commerce_http_latency_ms HTTP request latency summary in milliseconds.",
      "# TYPE commerce_http_latency_ms gauge",
      `commerce_http_latency_ms{quantile="0.50"} ${snap.http.latency.p50Ms}`,
      `commerce_http_latency_ms{quantile="0.95"} ${snap.http.latency.p95Ms}`,
      `commerce_http_latency_ms{quantile="0.99"} ${snap.http.latency.p99Ms}`,
      "# HELP commerce_orders_total Total orders created.",
      "# TYPE commerce_orders_total counter",
      `commerce_orders_total ${snap.commerce.ordersCreated}`,
      "# HELP commerce_orders_fulfilled_total Total orders fulfilled.",
      "# TYPE commerce_orders_fulfilled_total counter",
      `commerce_orders_fulfilled_total ${snap.commerce.ordersFulfilled}`,
      "# HELP commerce_orders_cancelled_total Total orders cancelled.",
      "# TYPE commerce_orders_cancelled_total counter",
      `commerce_orders_cancelled_total ${snap.commerce.ordersCancelled}`,
      "# HELP commerce_gross_revenue_usd Gross order revenue in USD.",
      "# TYPE commerce_gross_revenue_usd counter",
      `commerce_gross_revenue_usd ${snap.commerce.grossRevenue.toFixed(2)}`,
      "# HELP commerce_refunded_volume_usd Total refunded amount in USD.",
      "# TYPE commerce_refunded_volume_usd counter",
      `commerce_refunded_volume_usd ${snap.commerce.refundedVolume.toFixed(2)}`,
      "# HELP commerce_uptime_seconds Process uptime in seconds.",
      "# TYPE commerce_uptime_seconds gauge",
      `commerce_uptime_seconds ${snap.uptimeSeconds}`,
    ];
    for (const route of snap.http.routes) {
      const escapedRoute = route.route.replaceAll('"', '\\"');
      lines.push(
        `commerce_route_requests_total{method="${route.method}",route="${escapedRoute}"} ${route.requests}`,
      );
    }
    return `${lines.join("\n")}\n`;
  }

  private getOrCreateBucket(timestampMs: number): InternalBucket {
    const bucketKey = Math.floor(timestampMs / 60_000) * 60_000;
    let bucket = this.buckets.get(bucketKey);
    if (!bucket) {
      bucket = {
        bucketKey,
        requests: 0,
        errors: 0,
        orders: 0,
        revenue: 0,
        refunds: 0,
        refundAmount: 0,
      };
      this.buckets.set(bucketKey, bucket);
      if (this.buckets.size > MAX_BUCKETS) {
        const oldestKey = Math.min(...this.buckets.keys());
        this.buckets.delete(oldestKey);
      }
    }
    return bucket;
  }

  private pushBounded(target: number[], value: number, maxSize: number): void {
    target.push(value);
    if (target.length > maxSize) {
      target.shift();
    }
  }
}
