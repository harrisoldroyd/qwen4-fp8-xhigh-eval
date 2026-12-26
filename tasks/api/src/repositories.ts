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
import { InMemoryStore } from "./store.ts";

export class UserRepository {
  private readonly store: InMemoryStore;

  constructor(store: InMemoryStore) {
    this.store = store;
  }

  async create(user: User): Promise<User> {
    this.store.users.set(user.id, structuredClone(user));
    return structuredClone(user);
  }

  async findById(id: string): Promise<User | null> {
    const user = this.store.users.get(id);
    return user ? structuredClone(user) : null;
  }

  async findByEmail(email: string): Promise<User | null> {
    const normalized = email.trim().toLowerCase();
    for (const user of this.store.users.values()) {
      if (user.email.toLowerCase() === normalized) return structuredClone(user);
    }
    return null;
  }

  async list(): Promise<User[]> {
    return [...this.store.users.values()].map((user) => structuredClone(user));
  }
}

export class CategoryRepository {
  private readonly store: InMemoryStore;

  constructor(store: InMemoryStore) {
    this.store = store;
  }

  async create(category: Category): Promise<Category> {
    this.store.categories.set(category.id, structuredClone(category));
    return structuredClone(category);
  }

  async findById(id: string): Promise<Category | null> {
    const category = this.store.categories.get(id);
    return category ? structuredClone(category) : null;
  }

  async findBySlug(slug: string): Promise<Category | null> {
    for (const category of this.store.categories.values()) {
      if (category.slug === slug) return structuredClone(category);
    }
    return null;
  }

  async list(): Promise<Category[]> {
    return [...this.store.categories.values()]
      .map((category) => structuredClone(category))
      .sort((left, right) => left.name.localeCompare(right.name));
  }
}

export class ProductRepository {
  private readonly store: InMemoryStore;

  constructor(store: InMemoryStore) {
    this.store = store;
  }

  async create(product: Product): Promise<Product> {
    this.store.products.set(product.id, structuredClone(product));
    return structuredClone(product);
  }

  async findById(id: string): Promise<Product | null> {
    const product = this.store.products.get(id);
    return product ? structuredClone(product) : null;
  }

  async findByIds(ids: string[]): Promise<Product[]> {
    const products: Product[] = [];
    for (const id of ids) {
      const product = this.store.products.get(id);
      if (product) products.push(structuredClone(product));
    }
    return products;
  }

  async update(id: string, patch: Partial<Product>): Promise<Product | null> {
    const current = this.store.products.get(id);
    if (!current) return null;
    const updated = { ...current, ...patch, id: current.id };
    this.store.products.set(id, structuredClone(updated));
    return structuredClone(updated);
  }

  async listAll(): Promise<Product[]> {
    return [...this.store.products.values()].map((product) => structuredClone(product));
  }
}

export class CartRepository {
  private readonly store: InMemoryStore;

  constructor(store: InMemoryStore) {
    this.store = store;
  }

  async findByUser(userId: string): Promise<Cart | null> {
    const cart = this.store.carts.get(userId);
    return cart ? structuredClone(cart) : null;
  }

  async save(cart: Cart): Promise<Cart> {
    this.store.carts.set(cart.userId, structuredClone(cart));
    return structuredClone(cart);
  }

  async remove(userId: string): Promise<void> {
    this.store.carts.delete(userId);
  }
}

export class DiscountRepository {
  private readonly store: InMemoryStore;

  constructor(store: InMemoryStore) {
    this.store = store;
  }

  async create(discount: DiscountCode): Promise<DiscountCode> {
    this.store.discounts.set(discount.code, structuredClone(discount));
    return structuredClone(discount);
  }

  async findByCode(code: string): Promise<DiscountCode | null> {
    const discount = this.store.discounts.get(code);
    return discount ? structuredClone(discount) : null;
  }

  async list(): Promise<DiscountCode[]> {
    return [...this.store.discounts.values()].map((discount) => structuredClone(discount));
  }

  async countUses(code: string): Promise<number> {
    const discount = this.store.discounts.get(code);
    return discount ? discount.uses : 0;
  }

  async save(discount: DiscountCode): Promise<DiscountCode> {
    this.store.discounts.set(discount.code, structuredClone(discount));
    return structuredClone(discount);
  }
}

export class ReservationRepository {
  private readonly store: InMemoryStore;

  constructor(store: InMemoryStore) {
    this.store = store;
  }

  async create(reservation: Reservation): Promise<Reservation> {
    this.store.reservations.set(reservation.id, structuredClone(reservation));
    return structuredClone(reservation);
  }

  async findById(id: string): Promise<Reservation | null> {
    const reservation = this.store.reservations.get(id);
    return reservation ? structuredClone(reservation) : null;
  }

  async findByGroup(groupId: string): Promise<Reservation[]> {
    return [...this.store.reservations.values()]
      .filter((reservation) => reservation.groupId === groupId)
      .map((reservation) => structuredClone(reservation));
  }

  async save(reservation: Reservation): Promise<Reservation> {
    this.store.reservations.set(reservation.id, structuredClone(reservation));
    return structuredClone(reservation);
  }

  async findHeldExpired(now: Date): Promise<Reservation[]> {
    const timestamp = now.getTime();
    return [...this.store.reservations.values()]
      .filter(
        (reservation) =>
          reservation.status === "held" && Date.parse(reservation.expiresAt) <= timestamp,
      )
      .map((reservation) => structuredClone(reservation));
  }
}

export class OrderRepository {
  private readonly store: InMemoryStore;

  constructor(store: InMemoryStore) {
    this.store = store;
  }

  async create(order: Order): Promise<Order> {
    this.store.orders.set(order.id, structuredClone(order));
    return structuredClone(order);
  }

  async findById(id: string): Promise<Order | null> {
    const order = this.store.orders.get(id);
    return order ? structuredClone(order) : null;
  }

  async listByUser(userId: string): Promise<Order[]> {
    return [...this.store.orders.values()]
      .filter((order) => order.userId === userId)
      .map((order) => structuredClone(order))
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  }

  async listAll(): Promise<Order[]> {
    return [...this.store.orders.values()]
      .map((order) => structuredClone(order))
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  }

  async save(order: Order): Promise<Order> {
    this.store.orders.set(order.id, structuredClone(order));
    return structuredClone(order);
  }
}

export class PaymentRepository {
  private readonly store: InMemoryStore;

  constructor(store: InMemoryStore) {
    this.store = store;
  }

  async create(payment: Payment): Promise<Payment> {
    this.store.payments.set(payment.id, structuredClone(payment));
    return structuredClone(payment);
  }

  async findById(id: string): Promise<Payment | null> {
    const payment = this.store.payments.get(id);
    return payment ? structuredClone(payment) : null;
  }

  async findByIdempotencyKey(idempotencyKey: string): Promise<Payment | null> {
    for (const payment of this.store.payments.values()) {
      if (payment.idempotencyKey === idempotencyKey) return structuredClone(payment);
    }
    return null;
  }

  async listByOrder(orderId: string): Promise<Payment[]> {
    return [...this.store.payments.values()]
      .filter((payment) => payment.orderId === orderId)
      .map((payment) => structuredClone(payment))
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  }

  async latestForOrder(orderId: string): Promise<Payment | null> {
    const payments = await this.listByOrder(orderId);
    return payments[0] ?? null;
  }

  async save(payment: Payment): Promise<Payment> {
    this.store.payments.set(payment.id, structuredClone(payment));
    return structuredClone(payment);
  }
}

export class RefundRepository {
  private readonly store: InMemoryStore;

  constructor(store: InMemoryStore) {
    this.store = store;
  }

  async create(refund: Refund): Promise<Refund> {
    this.store.refunds.set(refund.id, structuredClone(refund));
    return structuredClone(refund);
  }

  async listByOrder(orderId: string): Promise<Refund[]> {
    return [...this.store.refunds.values()]
      .filter((refund) => refund.orderId === orderId)
      .map((refund) => structuredClone(refund))
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt));
  }

  async listByPayment(paymentId: string): Promise<Refund[]> {
    return [...this.store.refunds.values()]
      .filter((refund) => refund.paymentId === paymentId)
      .map((refund) => structuredClone(refund))
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt));
  }

  async totalForOrder(orderId: string): Promise<number> {
    let total = 0;
    for (const refund of this.store.refunds.values()) {
      if (refund.orderId === orderId && refund.status === "succeeded") {
        total += refund.amount;
      }
    }
    return Math.round(total * 100) / 100;
  }
}

export interface Repositories {
  users: UserRepository;
  categories: CategoryRepository;
  products: ProductRepository;
  carts: CartRepository;
  discounts: DiscountRepository;
  reservations: ReservationRepository;
  orders: OrderRepository;
  payments: PaymentRepository;
  refunds: RefundRepository;
}

export function createRepositories(store: InMemoryStore): Repositories {
  return {
    users: new UserRepository(store),
    categories: new CategoryRepository(store),
    products: new ProductRepository(store),
    carts: new CartRepository(store),
    discounts: new DiscountRepository(store),
    reservations: new ReservationRepository(store),
    orders: new OrderRepository(store),
    payments: new PaymentRepository(store),
    refunds: new RefundRepository(store),
  };
}
