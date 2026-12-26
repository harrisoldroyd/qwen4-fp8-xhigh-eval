import type {
  Cart,
  Category,
  DiscountCode,
  Order,
  Payment,
  Product,
  Refund,
  Reservation,
  User,
} from "./types.ts";

function cloneMap<K, V>(source: Map<K, V>): Map<K, V> {
  const copy = new Map<K, V>();
  for (const [key, value] of source.entries()) {
    copy.set(key, structuredClone(value));
  }
  return copy;
}

interface StoreSnapshot {
  users: Map<string, User>;
  categories: Map<string, Category>;
  products: Map<string, Product>;
  carts: Map<string, Cart>;
  discounts: Map<string, DiscountCode>;
  reservations: Map<string, Reservation>;
  orders: Map<string, Order>;
  payments: Map<string, Payment>;
  refunds: Map<string, Refund>;
}

export class InMemoryStore {
  private transactionQueue: Promise<unknown> = Promise.resolve();
  readonly users = new Map<string, User>();
  readonly categories = new Map<string, Category>();
  readonly products = new Map<string, Product>();
  readonly carts = new Map<string, Cart>();
  readonly discounts = new Map<string, DiscountCode>();
  readonly reservations = new Map<string, Reservation>();
  readonly orders = new Map<string, Order>();
  readonly payments = new Map<string, Payment>();
  readonly refunds = new Map<string, Refund>();

  private snapshot(): StoreSnapshot {
    return {
      users: cloneMap(this.users),
      categories: cloneMap(this.categories),
      products: cloneMap(this.products),
      carts: cloneMap(this.carts),
      discounts: cloneMap(this.discounts),
      reservations: cloneMap(this.reservations),
      orders: cloneMap(this.orders),
      payments: cloneMap(this.payments),
      refunds: cloneMap(this.refunds),
    };
  }

  private restore(snapshot: StoreSnapshot): void {
    const maps = [
      [this.users, snapshot.users],
      [this.categories, snapshot.categories],
      [this.products, snapshot.products],
      [this.carts, snapshot.carts],
      [this.discounts, snapshot.discounts],
      [this.reservations, snapshot.reservations],
      [this.orders, snapshot.orders],
      [this.payments, snapshot.payments],
      [this.refunds, snapshot.refunds],
    ] as const;

    for (const [target, source] of maps) {
      target.clear();
      for (const [key, value] of source.entries()) {
        target.set(key, value);
      }
    }
  }

  async transaction<T>(work: () => T | Promise<T>): Promise<T> {
    // Serialize transactions so a failing rollback can never restore a stale snapshot over
    // writes made by a concurrently-running transaction.
    const previous = this.transactionQueue;
    const { promise, resolve } = Promise.withResolvers<void>();
    this.transactionQueue = promise;
    await previous;
    try {
      const snapshot = this.snapshot();
      try {
        return await work();
      } catch (error) {
        this.restore(snapshot);
        throw error;
      }
    } finally {
      resolve();
    }
  }

  reset(): void {
    this.users.clear();
    this.categories.clear();
    this.products.clear();
    this.carts.clear();
    this.discounts.clear();
    this.reservations.clear();
    this.orders.clear();
    this.payments.clear();
    this.refunds.clear();
  }
}
