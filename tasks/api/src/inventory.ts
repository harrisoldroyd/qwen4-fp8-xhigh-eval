import type { Product, Reservation } from "./types.ts";
import type { ProductRepository, ReservationRepository } from "./repositories.ts";
import type { InMemoryStore } from "./store.ts";
import { ConflictError, NotFoundError, UnprocessableError, ValidationError } from "./errors.ts";
import { newId, nowIso } from "./utils.ts";

export const RESERVATION_HOLD_MS = 5 * 60 * 1000;

export interface ReservationRequest {
  productId: string;
  quantity: number;
}

export class InventoryService {
  private readonly store: InMemoryStore;
  private readonly products: ProductRepository;
  private readonly reservations: ReservationRepository;
  private readonly onProductChanged: (productId: string, product: Product) => void;
  private readonly now: () => Date;
  private readonly onReservationExpired: (groupId: string, released: number) => void | Promise<void>;

  constructor(
    store: InMemoryStore,
    products: ProductRepository,
    reservations: ReservationRepository,
    onProductChanged: (productId: string, product: Product) => void,
    now: () => Date = () => new Date(),
    onReservationExpired: (groupId: string, released: number) => void | Promise<void> = () => {},
  ) {
    this.store = store;
    this.products = products;
    this.reservations = reservations;
    this.onProductChanged = onProductChanged;
    this.now = now;
    this.onReservationExpired = onReservationExpired;
  }

  async reserve(
    userId: string,
    groupId: string,
    items: ReservationRequest[],
    holdMs = RESERVATION_HOLD_MS,
  ): Promise<Reservation[]> {
    if (items.length === 0) throw new ValidationError("At least one item is required");
    return this.store.transaction(async () => {
      const reservations: Reservation[] = [];
      const now = this.now();
      for (const item of items) {
        if (!Number.isInteger(item.quantity) || item.quantity < 1) {
          throw new ValidationError("Reservation quantity must be a positive integer");
        }
        const product = await this.products.findById(item.productId);
        if (!product) throw new NotFoundError("Product");
        const available = product.stockOnHand - product.reserved;
        if (item.quantity > available) {
          throw new UnprocessableError(
            "INSUFFICIENT_STOCK",
            `Only ${Math.max(0, available)} units of ${product.name} are available`,
          );
        }

        product.reserved += item.quantity;
        const updated = await this.products.update(product.id, { reserved: product.reserved });

        const reservation: Reservation = {
          id: newId("rsv"),
          groupId,
          userId,
          productId: product.id,
          quantity: item.quantity,
          status: "held",
          expiresAt: new Date(now.getTime() + holdMs).toISOString(),
          createdAt: nowIso(now),
        };
        await this.reservations.create(reservation);
        reservations.push(reservation);
        this.onProductChanged(product.id, updated ?? product);
      }
      return reservations;
    });
  }

  async commitGroup(groupId: string): Promise<Reservation[]> {
    const reservations = await this.reservations.findByGroup(groupId);
    if (reservations.length === 0) throw new NotFoundError("Reservation");
    if (reservations.every((reservation) => reservation.status !== "held")) {
      throw new ConflictError("RESERVATION_EXPIRED", "The reservation is no longer held");
    }
    for (const reservation of reservations) {
      if (reservation.status !== "held") continue;
      const product = await this.products.findById(reservation.productId);
      if (!product) throw new NotFoundError("Product");
      product.stockOnHand = Math.max(0, product.stockOnHand - reservation.quantity);
      product.reserved = Math.max(0, product.reserved - reservation.quantity);
      const updated = await this.products.update(product.id, {
        stockOnHand: product.stockOnHand,
        reserved: product.reserved,
      });
      reservation.status = "committed";
      await this.reservations.save(reservation);
      this.onProductChanged(product.id, updated ?? product);
    }
    return this.reservations.findByGroup(groupId);
  }

  async releaseHeldGroup(groupId: string): Promise<number> {
    const reservations = await this.reservations.findByGroup(groupId);
    let released = 0;
    for (const reservation of reservations) {
      if (reservation.status !== "held") continue;
      const product = await this.products.findById(reservation.productId);
      if (product) {
        product.reserved = Math.max(0, product.reserved - reservation.quantity);
        const updated = await this.products.update(product.id, { reserved: product.reserved });
        this.onProductChanged(product.id, updated ?? product);
      }
      reservation.status = "released";
      await this.reservations.save(reservation);
      released += 1;
    }
    return released;
  }

  async releaseGroup(groupId: string): Promise<Reservation[]> {
    const reservations = await this.reservations.findByGroup(groupId);
    for (const reservation of reservations) {
      if (reservation.status === "released") continue;
      const product = await this.products.findById(reservation.productId);
      if (product) {
        if (reservation.status === "committed") {
          product.stockOnHand += reservation.quantity;
        } else {
          product.reserved = Math.max(0, product.reserved - reservation.quantity);
        }
        const updated = await this.products.update(product.id, {
          stockOnHand: product.stockOnHand,
          reserved: product.reserved,
        });
        this.onProductChanged(product.id, updated ?? product);
      }
      reservation.status = "released";
      await this.reservations.save(reservation);
    }
    return this.reservations.findByGroup(groupId);
  }

  async reservationsForUser(userId: string): Promise<Reservation[]> {
    return [...this.store.reservations.values()]
      .filter((reservation) => reservation.userId === userId)
      .map((reservation) => structuredClone(reservation))
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  }

  async expireHeldReservations(): Promise<number> {
    const expired = await this.reservations.findHeldExpired(this.now());
    const expiredGroups = new Map<string, number>();
    let released = 0;
    for (const reservation of expired) {
      const product = await this.products.findById(reservation.productId);
      if (product) {
        product.reserved = Math.max(0, product.reserved - reservation.quantity);
        const updated = await this.products.update(product.id, { reserved: product.reserved });
        this.onProductChanged(product.id, updated ?? product);
      }
      reservation.status = "released";
      await this.reservations.save(reservation);
      expiredGroups.set(reservation.groupId, (expiredGroups.get(reservation.groupId) ?? 0) + 1);
      released += 1;
    }
    for (const [groupId, groupReleased] of expiredGroups) {
      await this.onReservationExpired(groupId, groupReleased);
    }
    return released;
  }

  async availability(productId: string): Promise<{ stockOnHand: number; reserved: number }> {
    const product = await this.products.findById(productId);
    if (!product) throw new NotFoundError("Product");
    return { stockOnHand: product.stockOnHand, reserved: product.reserved };
  }
}
