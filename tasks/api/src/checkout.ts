import type {
  CheckoutInput,
  CheckoutResult,
  Currency,
  Order,
  OrderItem,
  Payment,
} from "./types.ts";
import type { InMemoryStore } from "./store.ts";
import type { CartService } from "./cart.ts";
import type { DiscountService } from "./discounts.ts";
import type { InventoryService } from "./inventory.ts";
import type { OrderService } from "./orders.ts";
import type { PaymentService } from "./payments.ts";
import { ConflictError, ValidationError } from "./errors.ts";
import { CURRENCY, calculateTax, newId, nowIso, roundCurrency, sumMoney } from "./utils.ts";

interface CheckoutCacheEntry {
  result: CheckoutResult;
  signature: string;
  createdAt: string;
}

const CHECKOUT_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

export class CheckoutService {
  private readonly store: InMemoryStore;
  private readonly carts: CartService;
  private readonly discounts: DiscountService;
  private readonly inventory: InventoryService;
  private readonly orders: OrderService;
  private readonly payments: PaymentService;
  private readonly checkouts = new Map<string, CheckoutCacheEntry>();
  private readonly checkoutQueues = new Map<string, Promise<unknown>>();

  constructor(
    store: InMemoryStore,
    carts: CartService,
    discounts: DiscountService,
    inventory: InventoryService,
    orders: OrderService,
    payments: PaymentService,
  ) {
    this.store = store;
    this.carts = carts;
    this.discounts = discounts;
    this.inventory = inventory;
    this.orders = orders;
    this.payments = payments;
  }

  private signatureFor(userId: string, input: CheckoutInput): string {
    return JSON.stringify([userId, input.discountCode ?? null]);
  }

  private checkoutCached(userId: string, input: CheckoutInput): CheckoutResult | null {
    const key = input.idempotencyKey;
    if (!key) return null;
    const entry = this.checkouts.get(`${userId}:${key}`);
    if (!entry) return null;
    if (Date.now() - Date.parse(entry.createdAt) > CHECKOUT_CACHE_TTL_MS) {
      this.checkouts.delete(`${userId}:${key}`);
      return null;
    }
    if (entry.signature !== this.signatureFor(userId, input)) {
      throw new ConflictError(
        "IDEMPOTENCY_KEY_CONFLICT",
        "The idempotency key was already used for a different checkout",
      );
    }
    return { order: structuredClone(entry.result.order), payment: structuredClone(entry.result.payment) };
  }

  private withCheckoutLock<T>(userId: string, work: () => Promise<T>): Promise<T> {
    const previous = this.checkoutQueues.get(userId) ?? Promise.resolve();
    const next = previous.then(work, work);
    const tail = next.then(
      () => undefined,
      () => undefined,
    );
    this.checkoutQueues.set(userId, tail);
    void tail.finally(() => {
      if (this.checkoutQueues.get(userId) === tail) {
        this.checkoutQueues.delete(userId);
      }
    });
    return next;
  }

  async checkout(userId: string, input: CheckoutInput): Promise<CheckoutResult> {
    const cached = this.checkoutCached(userId, input);
    if (cached) return cached;
    return this.withCheckoutLock(userId, async () => {
      const replay = this.checkoutCached(userId, input);
      if (replay) return replay;
      return this.runCheckout(userId, input);
    });
  }

  private async runCheckout(userId: string, input: CheckoutInput): Promise<CheckoutResult> {
    const cart = await this.carts.getCart(userId);
    if (cart.items.length === 0) {
      throw new ValidationError("Cart is empty");
    }

    const subtotal = sumMoney(cart.items.map((item) => item.lineTotal));
    const orderItems: OrderItem[] = cart.items.map((item) => ({
      productId: item.productId,
      name: item.product.name,
      unitPrice: item.product.price,
      quantity: item.quantity,
      lineTotal: item.lineTotal,
    }));

    const reservationGroupId = newId("grp");
    let discountCode: string | null = null;
    let discountAmount = 0;
    try {
      if (input.discountCode) {
        const discount = await this.discounts.consume(
          input.discountCode,
          subtotal,
          reservationGroupId,
        );
        discountCode = discount.code;
        discountAmount = Math.min(subtotal, this.discounts.computeAmount(discount, subtotal));
      }

      const tax = calculateTax(subtotal);
      const total = Math.max(0, roundCurrency(subtotal + tax - discountAmount));

      await this.inventory.reserve(
        userId,
        reservationGroupId,
        cart.items.map((item) => ({ productId: item.productId, quantity: item.quantity })),
      );

      const idempotencyKey = input.idempotencyKey ?? newId("idem");
      const orderId = newId("ord");
      const authorization = await this.payments.authorize({
        userId,
        orderId,
        amount: total,
        currency: CURRENCY as Currency,
        idempotencyKey,
      });
      const payment: Payment = authorization.payment;

      await this.store.transaction(async () => {
        await this.inventory.commitGroup(reservationGroupId);
      });

      let order: Order;
      try {
        order = await this.store.transaction(async () => {
          return this.orders.createOrder({
            id: orderId,
            userId,
            items: orderItems,
            subtotal,
            discountCode,
            discountAmount,
            tax,
            total,
            paymentId: payment.id,
            reservationGroupId,
          });
        });
      } catch (error) {
        await this.inventory.releaseHeldGroup(reservationGroupId);
        throw error;
      }

      if (discountCode) {
        this.discounts.commitGroupUse(reservationGroupId);
      }

      await this.carts.clear(userId);
      const result: CheckoutResult = { order, payment };
      if (input.idempotencyKey) {
        this.checkouts.set(`${userId}:${input.idempotencyKey}`, {
          result: structuredClone(result),
          signature: this.signatureFor(userId, input),
          createdAt: nowIso(),
        });
      }
      return result;
    } catch (error) {
      if (discountCode) await this.discounts.releaseUse(discountCode, reservationGroupId);
      throw error;
    }
  }
}
