import type { Cart, CartView } from "./types.ts";
import type { CartRepository } from "./repositories.ts";
import type { CatalogueService } from "./catalogue.ts";
import { NotFoundError, UnprocessableError, ValidationError } from "./errors.ts";
import { lineTotal, newId, nowIso, sumMoney, timestampNow } from "./utils.ts";

export class CartService {
  private readonly carts: CartRepository;
  private readonly catalogue: CatalogueService;
  private readonly cartMutations = new Map<string, Promise<unknown>>();

  constructor(carts: CartRepository, catalogue: CatalogueService) {
    this.carts = carts;
    this.catalogue = catalogue;
  }

  private runExclusive<T>(userId: string, work: () => Promise<T>): Promise<T> {
    const previous = this.cartMutations.get(userId) ?? Promise.resolve();
    const next = previous.then(work, work);
    const tail = next.then(
      () => undefined,
      () => undefined,
    );
    this.cartMutations.set(userId, tail);
    void tail.finally(() => {
      this.cartMutations.delete(userId);
    });
    return next;
  }

  private async loadOrCreate(userId: string): Promise<Cart> {
    const existing = await this.carts.findByUser(userId);
    if (existing) return existing;
    const timestamp = nowIso();
    const cart: Cart = {
      id: newId("crt"),
      userId,
      items: [],
      createdAt: timestamp,
      updatedAt: timestampNow(),
    };
    return this.carts.save(cart);
  }

  async getCart(userId: string): Promise<CartView> {
    const cart = await this.loadOrCreate(userId);
    return this.toView(cart);
  }

  async addItem(userId: string, productId: string, quantity: number): Promise<CartView> {
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 99) {
      throw new ValidationError("Quantity must be an integer between 1 and 99");
    }
    return this.runExclusive(userId, async () => {
      const product = await this.catalogue.getProduct(productId);
      const cart = await this.loadOrCreate(userId);
      const item = cart.items.find((candidate) => candidate.productId === productId);
      const nextQuantity = (item?.quantity ?? 0) + quantity;
      if (nextQuantity > 99) {
        throw new ValidationError("Quantity must be an integer between 1 and 99");
      }
      if (product.stockOnHand - product.reserved < nextQuantity) {
        throw new UnprocessableError("INSUFFICIENT_STOCK", "Requested quantity is not available");
      }

      if (item) {
        item.quantity = nextQuantity;
      } else {
        cart.items.push({ productId, quantity });
      }
      cart.updatedAt = timestampNow();
      await this.carts.save(cart);
      return this.toView(cart);
    });
  }

  async updateQuantity(userId: string, productId: string, quantity: number): Promise<CartView> {
    if (!Number.isInteger(quantity) || quantity < 0 || quantity > 99) {
      throw new ValidationError("Quantity must be an integer between 0 and 99");
    }
    const cart = await this.loadOrCreate(userId);
    const item = cart.items.find((candidate) => candidate.productId === productId);
    if (!item) throw new NotFoundError("Cart item");

    if (quantity === 0) {
      cart.items = cart.items.filter((candidate) => candidate.productId !== productId);
    } else {
      item.quantity = quantity;
    }
    cart.updatedAt = timestampNow();
    await this.carts.save(cart);
    return this.toView(cart);
  }

  async removeItem(userId: string, productId: string): Promise<CartView> {
    const cart = await this.loadOrCreate(userId);
    const before = cart.items.length;
    cart.items = cart.items.filter((item) => item.productId !== productId);
    if (cart.items.length === before) throw new NotFoundError("Cart item");
    cart.updatedAt = timestampNow();
    await this.carts.save(cart);
    return this.toView(cart);
  }

  async clear(userId: string): Promise<void> {
    const cart = await this.carts.findByUser(userId);
    if (!cart) return;
    cart.items = [];
    cart.updatedAt = timestampNow();
    await this.carts.save(cart);
  }

  async toView(cart: Cart): Promise<CartView> {
    const items = [];
    let subtotal = 0;
    for (const item of cart.items) {
      const product = await this.catalogue.getProduct(item.productId);
      const total = lineTotal(product.price, item.quantity);
      subtotal += total;
      items.push({ ...item, product, lineTotal: total });
    }
    return {
      id: cart.id,
      userId: cart.userId,
      items,
      subtotal: sumMoney([subtotal]),
      updatedAt: cart.updatedAt,
    };
  }
}
