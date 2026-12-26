import type { Category, Order, Product, Refund, User } from "../types.ts";
import type {
  CartRepository,
  CategoryRepository,
  OrderRepository,
  ProductRepository,
  RefundRepository,
  UserRepository,
} from "../repositories.ts";
import { nowIso, roundCurrency } from "../utils.ts";

export interface FunnelMetrics {
  registeredUsers: number;
  activeCartUsers: number;
  purchasingUsers: number;
  repeatBuyers: number;
  totalOrders: number;
  fulfilledOrders: number;
  cancelledOrders: number;
  refundedOrders: number;
  partiallyRefundedOrders: number;
  userToOrderConversion: number;
  orderFulfillmentRate: number;
  orderCancellationRate: number;
  repeatBuyerRate: number;
}

export interface RevenueSummary {
  grossMerchandiseValue: number;
  totalDiscounts: number;
  totalTaxCollected: number;
  totalRefunded: number;
  netRevenue: number;
  averageOrderValue: number;
  medianOrderValue: number;
  discountUsageRate: number;
  refundRate: number;
}

export interface ProductPerformance {
  productId: string;
  name: string;
  categoryId: string | null;
  unitsSold: number;
  grossSales: number;
  orderCount: number;
  averageSellingPrice: number;
}

export interface CategoryRevenue {
  categoryId: string | null;
  categoryName: string;
  unitsSold: number;
  grossSales: number;
  shareOfGmv: number;
}

export interface DiscountPerformance {
  code: string;
  redemptions: number;
  totalDiscountGiven: number;
  attributedOrderTotal: number;
  averageOrderTotal: number;
}

export interface TimeSeriesPoint {
  bucket: string;
  orders: number;
  gmv: number;
  discounts: number;
  tax: number;
  refunds: number;
  netRevenue: number;
}

export interface AnalyticsReport {
  generatedAt: string;
  window: {
    since: string | null;
    until: string | null;
    granularity: "hour" | "day";
  };
  funnel: FunnelMetrics;
  revenue: RevenueSummary;
  topProducts: ProductPerformance[];
  byCategory: CategoryRevenue[];
  discounts: DiscountPerformance[];
  timeSeries: TimeSeriesPoint[];
}

export interface AnalyticsQuery {
  since?: string;
  until?: string;
  granularity?: "hour" | "day";
  topN?: number;
}

function ratio(numerator: number, denominator: number): number {
  if (denominator <= 0) return 0;
  return Number((numerator / denominator).toFixed(4));
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return roundCurrency(sorted[mid]);
  }
  return roundCurrency((sorted[mid - 1] + sorted[mid]) / 2);
}

function bucketKeyFor(isoTimestamp: string, granularity: "hour" | "day"): string {
  const date = new Date(isoTimestamp);
  if (Number.isNaN(date.getTime())) return "unknown";
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  if (granularity === "day") {
    return `${year}-${month}-${day}`;
  }
  const hour = String(date.getUTCHours()).padStart(2, "0");
  return `${year}-${month}-${day}T${hour}:00Z`;
}

export class AnalyticsProcessor {
  private readonly users: UserRepository;
  private readonly orders: OrderRepository;
  private readonly products: ProductRepository;
  private readonly categories: CategoryRepository;
  private readonly refunds: RefundRepository;
  private readonly carts: CartRepository;
  private readonly now: () => Date;

  constructor(
    deps: {
      users: UserRepository;
      orders: OrderRepository;
      products: ProductRepository;
      categories: CategoryRepository;
      refunds: RefundRepository;
      carts: CartRepository;
    },
    options: { now?: () => Date } = {},
  ) {
    this.users = deps.users;
    this.orders = deps.orders;
    this.products = deps.products;
    this.categories = deps.categories;
    this.refunds = deps.refunds;
    this.carts = deps.carts;
    this.now = options.now ?? (() => new Date());
  }

  async generateReport(query: AnalyticsQuery = {}): Promise<AnalyticsReport> {
    const granularity = query.granularity === "day" ? "day" : "hour";
    const topN = Math.max(1, Math.min(50, query.topN ?? 10));
    const sinceMs = query.since ? Date.parse(query.since) : Number.NaN;
    const untilMs = query.until ? Date.parse(query.until) : Number.NaN;

    const [allUsers, allOrders, allProducts, allCategories] = await Promise.all([
      this.users.list(),
      this.orders.listAll(),
      this.products.listAll(),
      this.categories.list(),
    ]);

    const filteredOrders = allOrders.filter((order) => {
      const ts = Date.parse(order.createdAt);
      if (!Number.isNaN(sinceMs) && ts < sinceMs) return false;
      if (!Number.isNaN(untilMs) && ts > untilMs) return false;
      return true;
    });

    const allRefunds: Refund[] = [];
    for (const order of filteredOrders) {
      const orderRefunds = await this.refunds.listByOrder(order.id);
      for (const refund of orderRefunds) {
        const ts = Date.parse(refund.createdAt);
        if (!Number.isNaN(sinceMs) && ts < sinceMs) continue;
        if (!Number.isNaN(untilMs) && ts > untilMs) continue;
        allRefunds.push(refund);
      }
    }

    const activeCartUsers = await this.countActiveCarts(allUsers);
    const productById = new Map<string, Product>();
    for (const product of allProducts) {
      productById.set(product.id, product);
    }
    const categoryById = new Map<string, Category>();
    for (const category of allCategories) {
      categoryById.set(category.id, category);
    }

    const funnel = this.computeFunnel(allUsers, filteredOrders, activeCartUsers);
    const revenue = this.computeRevenue(filteredOrders, allRefunds);
    const topProducts = this.computeTopProducts(filteredOrders, productById, topN);
    const byCategory = this.computeCategoryRevenue(
      filteredOrders,
      productById,
      categoryById,
      revenue.grossMerchandiseValue,
    );
    const discounts = this.computeDiscountPerformance(filteredOrders);
    const timeSeries = this.computeTimeSeries(filteredOrders, allRefunds, granularity);

    return {
      generatedAt: nowIso(this.now()),
      window: {
        since: Number.isNaN(sinceMs) ? null : new Date(sinceMs).toISOString(),
        until: Number.isNaN(untilMs) ? null : new Date(untilMs).toISOString(),
        granularity,
      },
      funnel,
      revenue,
      topProducts,
      byCategory,
      discounts,
      timeSeries,
    };
  }

  private async countActiveCarts(users: User[]): Promise<number> {
    let active = 0;
    for (const user of users) {
      const cart = await this.carts.findByUser(user.id);
      if (cart && cart.items.length > 0) {
        active += 1;
      }
    }
    return active;
  }

  private computeFunnel(users: User[], orders: Order[], activeCartUsers: number): FunnelMetrics {
    const ordersPerUser = new Map<string, number>();
    let fulfilledOrders = 0;
    let cancelledOrders = 0;
    let refundedOrders = 0;
    let partiallyRefundedOrders = 0;

    for (const order of orders) {
      ordersPerUser.set(order.userId, (ordersPerUser.get(order.userId) ?? 0) + 1);
      if (order.status === "fulfilled") fulfilledOrders += 1;
      else if (order.status === "cancelled") cancelledOrders += 1;
      else if (order.status === "refunded") refundedOrders += 1;
      else if (order.status === "partially_refunded") partiallyRefundedOrders += 1;
    }

    const purchasingUsers = ordersPerUser.size;
    let repeatBuyers = 0;
    for (const count of ordersPerUser.values()) {
      if (count >= 2) repeatBuyers += 1;
    }

    return {
      registeredUsers: users.length,
      activeCartUsers,
      purchasingUsers,
      repeatBuyers,
      totalOrders: orders.length,
      fulfilledOrders,
      cancelledOrders,
      refundedOrders,
      partiallyRefundedOrders,
      userToOrderConversion: ratio(purchasingUsers, users.length),
      orderFulfillmentRate: ratio(fulfilledOrders, orders.length),
      orderCancellationRate: ratio(cancelledOrders, orders.length),
      repeatBuyerRate: ratio(repeatBuyers, purchasingUsers),
    };
  }

  private computeRevenue(orders: Order[], refunds: Refund[]): RevenueSummary {
    const nonCancelled = orders.filter((order) => order.status !== "cancelled");
    let gmv = 0;
    let totalDiscounts = 0;
    let totalTaxCollected = 0;
    let discountedOrders = 0;
    const totals: number[] = [];

    for (const order of nonCancelled) {
      gmv = roundCurrency(gmv + order.total);
      totalDiscounts = roundCurrency(totalDiscounts + order.discountAmount);
      totalTaxCollected = roundCurrency(totalTaxCollected + order.tax);
      if (order.discountCode) discountedOrders += 1;
      totals.push(order.total);
    }

    let totalRefunded = 0;
    for (const refund of refunds) {
      if (refund.status === "succeeded") {
        totalRefunded = roundCurrency(totalRefunded + refund.amount);
      }
    }

    const averageOrderValue =
      nonCancelled.length > 0 ? roundCurrency(gmv / nonCancelled.length) : 0;

    return {
      grossMerchandiseValue: gmv,
      totalDiscounts,
      totalTaxCollected,
      totalRefunded,
      netRevenue: roundCurrency(Math.max(0, gmv - totalRefunded)),
      averageOrderValue,
      medianOrderValue: median(totals),
      discountUsageRate: ratio(discountedOrders, nonCancelled.length),
      refundRate: ratio(totalRefunded, gmv),
    };
  }

  private computeTopProducts(
    orders: Order[],
    productById: Map<string, Product>,
    topN: number,
  ): ProductPerformance[] {
    const stats = new Map<
      string,
      {
        productId: string;
        name: string;
        categoryId: string | null;
        unitsSold: number;
        grossSales: number;
        orderIds: Set<string>;
      }
    >();

    for (const order of orders) {
      if (order.status === "cancelled") continue;
      for (const item of order.items) {
        const product = productById.get(item.productId);
        let entry = stats.get(item.productId);
        if (!entry) {
          entry = {
            productId: item.productId,
            name: product?.name ?? item.name,
            categoryId: product?.categoryId ?? null,
            unitsSold: 0,
            grossSales: 0,
            orderIds: new Set<string>(),
          };
          stats.set(item.productId, entry);
        }
        entry.unitsSold += item.quantity;
        entry.grossSales = roundCurrency(entry.grossSales + item.lineTotal);
        entry.orderIds.add(order.id);
      }
    }

    return [...stats.values()]
      .map((entry) => ({
        productId: entry.productId,
        name: entry.name,
        categoryId: entry.categoryId,
        unitsSold: entry.unitsSold,
        grossSales: entry.grossSales,
        orderCount: entry.orderIds.size,
        averageSellingPrice:
          entry.unitsSold > 0 ? roundCurrency(entry.grossSales / entry.unitsSold) : 0,
      }))
      .sort(
        (left, right) =>
          right.grossSales - left.grossSales ||
          right.unitsSold - left.unitsSold ||
          left.name.localeCompare(right.name),
      )
      .slice(0, topN);
  }

  private computeCategoryRevenue(
    orders: Order[],
    productById: Map<string, Product>,
    categoryById: Map<string, Category>,
    totalGmv: number,
  ): CategoryRevenue[] {
    const buckets = new Map<
      string,
      { categoryId: string | null; categoryName: string; unitsSold: number; grossSales: number }
    >();

    for (const order of orders) {
      if (order.status === "cancelled") continue;
      for (const item of order.items) {
        const product = productById.get(item.productId);
        const categoryId = product?.categoryId ?? null;
        const key = categoryId ?? "__uncategorized__";
        let bucket = buckets.get(key);
        if (!bucket) {
          const categoryName = categoryId
            ? categoryById.get(categoryId)?.name ?? "Unknown Category"
            : "Uncategorized";
          bucket = { categoryId, categoryName, unitsSold: 0, grossSales: 0 };
          buckets.set(key, bucket);
        }
        bucket.unitsSold += item.quantity;
        bucket.grossSales = roundCurrency(bucket.grossSales + item.lineTotal);
      }
    }

    return [...buckets.values()]
      .map((bucket) => ({
        ...bucket,
        shareOfGmv: ratio(bucket.grossSales, totalGmv),
      }))
      .sort((left, right) => right.grossSales - left.grossSales);
  }

  private computeDiscountPerformance(orders: Order[]): DiscountPerformance[] {
    const byCode = new Map<
      string,
      { code: string; redemptions: number; totalDiscountGiven: number; attributedOrderTotal: number }
    >();

    for (const order of orders) {
      if (order.status === "cancelled" || !order.discountCode) continue;
      let entry = byCode.get(order.discountCode);
      if (!entry) {
        entry = {
          code: order.discountCode,
          redemptions: 0,
          totalDiscountGiven: 0,
          attributedOrderTotal: 0,
        };
        byCode.set(order.discountCode, entry);
      }
      entry.redemptions += 1;
      entry.totalDiscountGiven = roundCurrency(entry.totalDiscountGiven + order.discountAmount);
      entry.attributedOrderTotal = roundCurrency(entry.attributedOrderTotal + order.total);
    }

    return [...byCode.values()]
      .map((entry) => ({
        ...entry,
        averageOrderTotal:
          entry.redemptions > 0 ? roundCurrency(entry.attributedOrderTotal / entry.redemptions) : 0,
      }))
      .sort((left, right) => right.redemptions - left.redemptions || left.code.localeCompare(right.code));
  }

  private computeTimeSeries(
    orders: Order[],
    refunds: Refund[],
    granularity: "hour" | "day",
  ): TimeSeriesPoint[] {
    const map = new Map<string, TimeSeriesPoint>();

    const ensure = (bucket: string): TimeSeriesPoint => {
      let point = map.get(bucket);
      if (!point) {
        point = {
          bucket,
          orders: 0,
          gmv: 0,
          discounts: 0,
          tax: 0,
          refunds: 0,
          netRevenue: 0,
        };
        map.set(bucket, point);
      }
      return point;
    };

    for (const order of orders) {
      if (order.status === "cancelled") continue;
      const point = ensure(bucketKeyFor(order.createdAt, granularity));
      point.orders += 1;
      point.gmv = roundCurrency(point.gmv + order.total);
      point.discounts = roundCurrency(point.discounts + order.discountAmount);
      point.tax = roundCurrency(point.tax + order.tax);
    }

    for (const refund of refunds) {
      if (refund.status !== "succeeded") continue;
      const point = ensure(bucketKeyFor(refund.createdAt, granularity));
      point.refunds = roundCurrency(point.refunds + refund.amount);
    }

    const points = [...map.values()].sort((left, right) => left.bucket.localeCompare(right.bucket));
    for (const point of points) {
      point.netRevenue = roundCurrency(Math.max(0, point.gmv - point.refunds));
    }
    return points;
  }
}
