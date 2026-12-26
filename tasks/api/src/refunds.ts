import type {
  Currency,
  Order,
  Payment,
  PaymentGateway,
  Refund,
  RefundItemRequest,
} from "./types.ts";
import type { OrderRepository, RefundRepository } from "./repositories.ts";
import type { PaymentService } from "./payments.ts";
import { ConflictError, NotFoundError, ValidationError } from "./errors.ts";
import { CURRENCY, newId, nowIso, roundCurrency, timestampNow } from "./utils.ts";

export class RefundService {
  private readonly refunds: RefundRepository;
  private readonly orders: OrderRepository;
  private readonly payments: PaymentService;
  private readonly gateway: PaymentGateway;
  private readonly orderQueues = new Map<string, Promise<unknown>>();

  constructor(
    refunds: RefundRepository,
    orders: OrderRepository,
    payments: PaymentService,
    gateway: PaymentGateway,
  ) {
    this.refunds = refunds;
    this.orders = orders;
    this.payments = payments;
    this.gateway = gateway;
  }

  private serializeOrderRefund<T>(orderId: string, work: () => Promise<T>): Promise<T> {
    const previous = this.orderQueues.get(orderId) ?? Promise.resolve();
    const next = previous.then(work, work);
    const tail = next.then(
      () => undefined,
      () => undefined,
    );
    this.orderQueues.set(orderId, tail);
    void tail.finally(() => {
      if (this.orderQueues.get(orderId) === tail) {
        this.orderQueues.delete(orderId);
      }
    });
    return next;
  }

  async createRefund(
    orderId: string,
    userId: string,
    amount: number,
    paymentId?: string,
  ): Promise<Refund> {
    return this.serializeOrderRefund(orderId, async () => {
      const { order, payment } = await this.loadRefundTarget(orderId, userId, amount, paymentId);
      return this.processRefund(order, payment, userId, amount);
    });
  }

  async createItemRefund(
    orderId: string,
    userId: string,
    rawItems: RefundItemRequest[],
    paymentId?: string,
  ): Promise<Refund> {
    if (!Array.isArray(rawItems) || rawItems.length === 0) {
      throw new ValidationError("At least one refund item is required");
    }

    const merged = new Map<string, number>();
    for (const item of rawItems) {
      if (!item || typeof item.productId !== "string" || !item.productId.trim()) {
        throw new ValidationError("Each refund item must include a productId");
      }
      if (!Number.isInteger(item.quantity) || item.quantity < 1) {
        throw new ValidationError("Refund item quantity must be a positive integer");
      }
      merged.set(item.productId, (merged.get(item.productId) ?? 0) + item.quantity);
    }
    const items: RefundItemRequest[] = [...merged.entries()].map(([productId, quantity]) => ({
      productId,
      quantity,
    }));

    return this.serializeOrderRefund(orderId, async () => {
      const order = await this.orders.findById(orderId);
      if (!order || order.userId !== userId) throw new NotFoundError("Order");
      this.assertRefundable(order);

      const refundedQuantities = order.refundedQuantities ?? {};
      for (const req of items) {
        const orderItem = order.items.find((candidate) => candidate.productId === req.productId);
        if (!orderItem) {
          throw new ValidationError(`Product ${req.productId} is not part of this order`);
        }
        const alreadyRefunded = refundedQuantities[req.productId] ?? 0;
        if (alreadyRefunded + req.quantity > orderItem.quantity) {
          throw new ValidationError(
            `Requested refund quantity exceeds refundable quantity for ${orderItem.name}`,
          );
        }
      }

      const amount = this.calculateItemRefund(order, items);
      if (amount <= 0) {
        throw new ValidationError("Refund amount must be greater than zero");
      }
      const remaining = roundCurrency(order.total - order.refundedTotal);
      if (amount > remaining) {
        throw new ValidationError("Refund amount exceeds the remaining refundable balance");
      }

      const payment = await this.payments.getOrderPayment(
        order.id,
        paymentId ?? order.paymentId ?? undefined,
      );
      if (!payment) throw new NotFoundError("Payment");
      return this.processRefund(order, payment, userId, amount, items);
    });
  }

  private async loadRefundTarget(
    orderId: string,
    userId: string,
    amount: number,
    paymentId?: string,
  ): Promise<{ order: Order; payment: Payment }> {
    const order = await this.orders.findById(orderId);
    if (!order || order.userId !== userId) throw new NotFoundError("Order");
    this.assertRefundable(order);
    if (typeof amount !== "number" || !Number.isFinite(amount) || amount <= 0) {
      throw new ValidationError("Refund amount must be greater than zero");
    }
    const remaining = roundCurrency(order.total - order.refundedTotal);
    if (amount > remaining) {
      throw new ValidationError("Refund amount exceeds the remaining refundable balance");
    }
    const payment = await this.payments.getOrderPayment(
      order.id,
      paymentId ?? order.paymentId ?? undefined,
    );
    if (!payment) throw new NotFoundError("Payment");
    return { order, payment };
  }

  private assertRefundable(order: Order): void {
    if (order.status === "cancelled") {
      throw new ConflictError("ORDER_NOT_REFUNDABLE", "This order has been cancelled");
    }
    if (order.status === "refunded") {
      throw new ConflictError("ORDER_NOT_REFUNDABLE", "This order has already been refunded");
    }
    if (order.status === "fulfilled") {
      throw new ConflictError("ORDER_NOT_REFUNDABLE", "This order has been fulfilled");
    }
  }

  private async processRefund(
    order: Order,
    payment: Payment,
    userId: string,
    amount: number,
    items?: RefundItemRequest[],
  ): Promise<Refund> {
    const provider = await this.gateway.refund({
      orderId: order.id,
      paymentId: payment.id,
      amount: roundCurrency(amount),
      currency: CURRENCY as Currency,
      idempotencyKey: `${order.id}:${newId("rfq")}`,
    });

    const refund: Refund = {
      id: newId("ref"),
      orderId: order.id,
      paymentId: payment.id,
      userId,
      amount: roundCurrency(amount),
      ...(items ? { items } : {}),
      status: "succeeded",
      providerReference: provider.providerReference,
      createdAt: nowIso(),
    };
    await this.refunds.create(refund);

    if (items) {
      const refundedQuantities = { ...(order.refundedQuantities ?? {}) };
      for (const req of items) {
        refundedQuantities[req.productId] = (refundedQuantities[req.productId] ?? 0) + req.quantity;
      }
      order.refundedQuantities = refundedQuantities;
    }

    order.refundedTotal = roundCurrency(order.refundedTotal + refund.amount);
    const nextStatus = order.refundedTotal >= order.total ? "refunded" : "partially_refunded";
    order.status = nextStatus;
    order.updatedAt = timestampNow();
    await this.orders.save(order);

    await this.payments.updateStatus(payment, nextStatus);
    return refund;
  }

  private calculateItemRefund(order: Order, items: RefundItemRequest[]): number {
    // Each line is refunded its proportional share of what the shopper actually paid
    // (order.total). Deriving the share from order totals — rather than gross line prices
    // plus a separate tax apportionment — keeps the sum exact and makes item refunds work
    // on fully-discounted orders, where the taxable amount is zero.
    const grossSubtotal = roundCurrency(
      order.items.reduce((acc, line) => acc + line.unitPrice * line.quantity, 0),
    );
    if (grossSubtotal <= 0) return 0;

    let totalRefund = 0;
    for (const req of items) {
      const line = order.items.find((candidate) => candidate.productId === req.productId);
      if (!line) throw new ValidationError(`Product ${req.productId} is not part of this order`);
      const lineGross = roundCurrency(line.unitPrice * req.quantity);
      const share = roundCurrency((lineGross / grossSubtotal) * order.total);
      totalRefund = roundCurrency(totalRefund + share);
    }

    return totalRefund;
  }

  async listRefunds(orderId: string, userId: string): Promise<Refund[]> {
    const order = await this.orders.findById(orderId);
    if (!order || order.userId !== userId) throw new NotFoundError("Order");
    return this.refunds.listByOrder(orderId);
  }
}
