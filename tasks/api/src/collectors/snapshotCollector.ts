import type { Category, Product } from "../types.ts";
import type { CategoryRepository, ProductRepository } from "../repositories.ts";
import type { DomainEventBus } from "./eventBus.ts";
import { newId, nowIso, roundCurrency } from "../utils.ts";

export interface CategoryStockSummary {
  categoryId: string | null;
  categoryName: string;
  skuCount: number;
  unitsOnHand: number;
  unitsReserved: number;
  unitsAvailable: number;
  inventoryValue: number;
}

export interface LowStockAlert {
  productId: string;
  name: string;
  slug: string;
  stockOnHand: number;
  reserved: number;
  available: number;
  severity: "out_of_stock" | "critical" | "low";
}

export interface InventorySnapshot {
  id: string;
  capturedAt: string;
  totalSkus: number;
  totalUnitsOnHand: number;
  totalUnitsReserved: number;
  totalUnitsAvailable: number;
  totalInventoryValue: number;
  outOfStockCount: number;
  lowStockAlerts: LowStockAlert[];
  byCategory: CategoryStockSummary[];
  skuLevels: Record<string, { stockOnHand: number; reserved: number; price: number }>;
}

export interface SnapshotDelta {
  fromSnapshotId: string;
  toSnapshotId: string;
  fromCapturedAt: string;
  toCapturedAt: string;
  skuCountDelta: number;
  unitsOnHandDelta: number;
  unitsReservedDelta: number;
  inventoryValueDelta: number;
  changedSkus: Array<{
    productId: string;
    previousStock: number;
    currentStock: number;
    stockDelta: number;
    previousReserved: number;
    currentReserved: number;
    reservedDelta: number;
  }>;
}

export class InventorySnapshotCollector {
  private readonly products: ProductRepository;
  private readonly categories: CategoryRepository;
  private readonly bus?: DomainEventBus;
  private readonly now: () => Date;
  private readonly lowStockThreshold: number;
  private readonly criticalStockThreshold: number;
  private readonly maxSnapshots: number;
  private readonly snapshots: InventorySnapshot[] = [];

  constructor(
    products: ProductRepository,
    categories: CategoryRepository,
    options: {
      bus?: DomainEventBus;
      now?: () => Date;
      lowStockThreshold?: number;
      criticalStockThreshold?: number;
      maxSnapshots?: number;
    } = {},
  ) {
    this.products = products;
    this.categories = categories;
    this.bus = options.bus;
    this.now = options.now ?? (() => new Date());
    this.lowStockThreshold = options.lowStockThreshold ?? 5;
    this.criticalStockThreshold = options.criticalStockThreshold ?? 2;
    this.maxSnapshots = Math.max(5, options.maxSnapshots ?? 100);
  }

  async capture(actor = "system"): Promise<InventorySnapshot> {
    const [allProducts, allCategories] = await Promise.all([
      this.products.listAll(),
      this.categories.list(),
    ]);
    const categoryNames = new Map<string, string>();
    for (const category of allCategories) {
      categoryNames.set(category.id, category.name);
    }

    const snapshot = this.buildSnapshot(allProducts, categoryNames);
    this.snapshots.push(snapshot);
    if (this.snapshots.length > this.maxSnapshots) {
      this.snapshots.shift();
    }

    if (this.bus) {
      this.bus.publish("snapshot.captured", {
        actor,
        resourceType: "inventory_snapshot",
        resourceId: snapshot.id,
        payload: {
          totalSkus: snapshot.totalSkus,
          totalUnitsOnHand: snapshot.totalUnitsOnHand,
          totalUnitsReserved: snapshot.totalUnitsReserved,
          totalInventoryValue: snapshot.totalInventoryValue,
          lowStockAlertCount: snapshot.lowStockAlerts.length,
        },
      });
    }

    return structuredClone(snapshot);
  }

  list(limit = 20): InventorySnapshot[] {
    const clamped = Math.max(1, Math.min(this.maxSnapshots, limit));
    return this.snapshots.slice(-clamped).reverse().map((snap) => structuredClone(snap));
  }

  latest(): InventorySnapshot | null {
    if (this.snapshots.length === 0) return null;
    return structuredClone(this.snapshots[this.snapshots.length - 1]);
  }

  getById(id: string): InventorySnapshot | null {
    const found = this.snapshots.find((snap) => snap.id === id);
    return found ? structuredClone(found) : null;
  }

  computeDelta(fromId?: string, toId?: string): SnapshotDelta | null {
    if (this.snapshots.length < 2) return null;
    const fromSnap = fromId
      ? this.snapshots.find((snap) => snap.id === fromId)
      : this.snapshots[this.snapshots.length - 2];
    const toSnap = toId
      ? this.snapshots.find((snap) => snap.id === toId)
      : this.snapshots[this.snapshots.length - 1];
    if (!fromSnap || !toSnap) return null;

    const allProductIds = new Set<string>([
      ...Object.keys(fromSnap.skuLevels),
      ...Object.keys(toSnap.skuLevels),
    ]);
    const changedSkus: SnapshotDelta["changedSkus"] = [];
    for (const productId of [...allProductIds].sort()) {
      const prev = fromSnap.skuLevels[productId] ?? { stockOnHand: 0, reserved: 0, price: 0 };
      const curr = toSnap.skuLevels[productId] ?? { stockOnHand: 0, reserved: 0, price: 0 };
      const stockDelta = curr.stockOnHand - prev.stockOnHand;
      const reservedDelta = curr.reserved - prev.reserved;
      if (stockDelta !== 0 || reservedDelta !== 0) {
        changedSkus.push({
          productId,
          previousStock: prev.stockOnHand,
          currentStock: curr.stockOnHand,
          stockDelta,
          previousReserved: prev.reserved,
          currentReserved: curr.reserved,
          reservedDelta,
        });
      }
    }

    return {
      fromSnapshotId: fromSnap.id,
      toSnapshotId: toSnap.id,
      fromCapturedAt: fromSnap.capturedAt,
      toCapturedAt: toSnap.capturedAt,
      skuCountDelta: toSnap.totalSkus - fromSnap.totalSkus,
      unitsOnHandDelta: toSnap.totalUnitsOnHand - fromSnap.totalUnitsOnHand,
      unitsReservedDelta: toSnap.totalUnitsReserved - fromSnap.totalUnitsReserved,
      inventoryValueDelta: roundCurrency(toSnap.totalInventoryValue - fromSnap.totalInventoryValue),
      changedSkus,
    };
  }

  private buildSnapshot(
    allProducts: Product[],
    categoryNames: Map<string, string>,
  ): InventorySnapshot {
    let totalUnitsOnHand = 0;
    let totalUnitsReserved = 0;
    let totalUnitsAvailable = 0;
    let totalInventoryValue = 0;
    let outOfStockCount = 0;

    const alerts: LowStockAlert[] = [];
    const categoryBuckets = new Map<string, CategoryStockSummary>();
    const skuLevels: InventorySnapshot["skuLevels"] = {};

    for (const product of allProducts) {
      const available = Math.max(0, product.stockOnHand - product.reserved);
      const value = roundCurrency(product.stockOnHand * product.price);
      totalUnitsOnHand += product.stockOnHand;
      totalUnitsReserved += product.reserved;
      totalUnitsAvailable += available;
      totalInventoryValue = roundCurrency(totalInventoryValue + value);

      skuLevels[product.id] = {
        stockOnHand: product.stockOnHand,
        reserved: product.reserved,
        price: product.price,
      };

      if (available === 0) {
        outOfStockCount += 1;
        alerts.push({
          productId: product.id,
          name: product.name,
          slug: product.slug,
          stockOnHand: product.stockOnHand,
          reserved: product.reserved,
          available,
          severity: "out_of_stock",
        });
      } else if (available <= this.criticalStockThreshold) {
        alerts.push({
          productId: product.id,
          name: product.name,
          slug: product.slug,
          stockOnHand: product.stockOnHand,
          reserved: product.reserved,
          available,
          severity: "critical",
        });
      } else if (available <= this.lowStockThreshold) {
        alerts.push({
          productId: product.id,
          name: product.name,
          slug: product.slug,
          stockOnHand: product.stockOnHand,
          reserved: product.reserved,
          available,
          severity: "low",
        });
      }

      const key = product.categoryId ?? "__uncategorized__";
      let bucket = categoryBuckets.get(key);
      if (!bucket) {
        const label = product.categoryId
          ? categoryNames.get(product.categoryId) ?? "Unknown Category"
          : "Uncategorized";
        bucket = {
          categoryId: product.categoryId,
          categoryName: label,
          skuCount: 0,
          unitsOnHand: 0,
          unitsReserved: 0,
          unitsAvailable: 0,
          inventoryValue: 0,
        };
        categoryBuckets.set(key, bucket);
      }
      bucket.skuCount += 1;
      bucket.unitsOnHand += product.stockOnHand;
      bucket.unitsReserved += product.reserved;
      bucket.unitsAvailable += available;
      bucket.inventoryValue = roundCurrency(bucket.inventoryValue + value);
    }

    const severityRank = { out_of_stock: 0, critical: 1, low: 2 };
    alerts.sort(
      (left, right) =>
        severityRank[left.severity] - severityRank[right.severity] ||
        left.available - right.available ||
        left.name.localeCompare(right.name),
    );

    const byCategory = [...categoryBuckets.values()].sort((left, right) =>
      left.categoryName.localeCompare(right.categoryName),
    );

    return {
      id: newId("snp"),
      capturedAt: nowIso(this.now()),
      totalSkus: allProducts.length,
      totalUnitsOnHand,
      totalUnitsReserved,
      totalUnitsAvailable,
      totalInventoryValue,
      outOfStockCount,
      lowStockAlerts: alerts,
      byCategory,
      skuLevels,
    };
  }
}

export type CategoryLookup = Pick<Category, "id" | "name">;
