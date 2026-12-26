import type { CreateOrderInput, Order } from "./types.ts";
import type { OrderRepository } from "./repositories.ts";
import type { InventoryService } from "./inventory.ts";
import { ConflictError, NotFoundError } from "./errors.ts";
import { newId, nowIso, timestampNow } from "./utils.ts";

export class OrderService {
  private readonly orders: OrderRepository;
  private readonly inventory: InventoryService;
  private readonly orderLocks = new Map<string, Promise<unknown>>();

  constructor(orders: OrderRepository, inventory: InventoryService) {
    this.orders = orders;
    this.inventory = inventory;
  }

  private withOrderLock<T>(orderId: string, work: () => Promise<T>): Promise<T> {
    const previous = this.orderLocks.get(orderId) ?? Promise.resolve();
    const next = previous.then(work, work);
    const tail = next.then(
      () => undefined,
      () => undefined,
    );
    this.orderLocks.set(orderId, tail);
    void tail.finally(() => {
      if (this.orderLocks.get(orderId) === tail) {
        this.orderLocks.delete(orderId);
      }
    });
    return next;
  }

  async createOrder(input: CreateOrderInput): Promise<Order> {
    const timestamp = new Date();
    const order: Order = {
      id: input.id ?? newId("ord"),
      userId: input.userId,
      items: input.items,
      subtotal: input.subtotal,
      discountCode: input.discountCode,
      discountAmount: input.discountAmount,
      tax: input.tax,
      total: input.total,
      status: "pending",
      paymentId: input.paymentId,
      reservationGroupId: input.reservationGroupId,
      refundedTotal: 0,
      refundedQuantities: {},
      createdAt: nowIso(timestamp),
      updatedAt: timestampNow(timestamp),
    };
    return this.orders.create(order);
  }

  async getOrder(orderId: string, userId: string): Promise<Order> {
    const order = await this.orders.findById(orderId);
    if (!order || order.userId !== userId) throw new NotFoundError("Order");
    return order;
  }

  async listOrders(userId: string): Promise<Order[]> {
    return this.orders.listByUser(userId);
  }

  async listAllOrders(): Promise<Order[]> {
    return this.orders.listAll();
  }

  async cancelOrder(orderId: string, userId: string): Promise<Order> {
    const order = await this.getOrder(orderId, userId);
    if (
      order.status === "cancelled" ||
      order.status === "refunded" ||
      order.status === "partially_refunded" ||
      order.status === "fulfilled"
    ) {
      throw new ConflictError("ORDER_NOT_CANCELLABLE", "This order cannot be cancelled");
    }
    await this.inventory.releaseGroup(order.reservationGroupId);
    return this.withOrderLock(orderId, async () => {
      const latest = await this.getOrder(orderId, userId);
      latest.status = "cancelled";
      latest.updatedAt = timestampNow();
      return this.orders.save(latest);
    });
  }

  async fulfillOrder(orderId: string): Promise<Order> {
    return this.withOrderLock(orderId, async () => {
      const order = await this.orders.findById(orderId);
      if (!order) throw new NotFoundError("Order");
      if (order.status === "cancelled" || order.status === "refunded") {
        throw new ConflictError("ORDER_NOT_FULFILLABLE", "This order cannot be fulfilled");
      }
      order.status = "fulfilled";
      order.updatedAt = timestampNow();
      return this.orders.save(order);
    });
  }
}
