import type {
  Address,
  CartItem,
  Discount,
  Order,
  OrderDraft,
  Product,
  Review,
  Session,
  User,
} from './types';
import { DISCOUNTS, PRODUCTS, REVIEWS } from './fixtures';
import { ALL_CATEGORIES, filterProducts, type ProductFilters } from '../lib/filtering';

export class ApiError extends Error {
  status: number;

  constructor(message: string, status = 500) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

interface Account {
  id: string;
  name: string;
  email: string;
  password: string;
  cartId: string;
}

const seedReviews = (): Review[] => REVIEWS.map((review) => ({ ...review }));

let products = PRODUCTS.map((product) => ({ ...product }));
let reviews = seedReviews();
let carts = new Map<string, CartItem[]>();
let orders: Order[] = [];
let users: Account[] = [
  {
    id: 'usr-ada',
    name: 'Ada Lovelace',
    email: 'ada@example.com',
    password: 'password123',
    cartId: 'cart-ada',
  },
  {
    id: 'usr-grace',
    name: 'Grace Hopper',
    email: 'grace@example.com',
    password: 'password123',
    cartId: 'cart-grace',
  },
];
let sessions = new Map<string, string>();
let idempotentOrders = new Map<string, string>();
let reviewSequence = 100;
let orderSequence = 1000;
let sessionSequence = 1;
let latencyMs = 15;

// Active session token for order-ownership checks. In this in-memory mock the
// storefront keeps exactly one session active at a time; set by login/register
// and cleared by signOut. Orders are scoped to this session's user so one
// customer cannot read or list another customer's orders.
let activeSessionToken: string | null = null;

function activeUserId(): string | null {
  if (!activeSessionToken) {
    return null;
  }
  return sessions.get(activeSessionToken) ?? null;
}

const wait = () =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, latencyMs);
  });

const toUser = (account: Account): User => ({
  id: account.id,
  name: account.name,
  email: account.email,
  cartId: account.cartId,
});

const cloneItems = (items: CartItem[]): CartItem[] => items.map((item) => ({ ...item }));

const cloneOrder = (order: Order): Order => ({
  ...order,
  items: cloneItems(order.items),
  address: { ...order.address },
});

function findProduct(productId: string): Product {
  const product = products.find((candidate) => candidate.id === productId);
  if (!product) {
    throw new ApiError('Product not found.', 404);
  }
  return product;
}

function cartFor(cartId: string): CartItem[] {
  if (!carts.has(cartId)) {
    carts.set(cartId, []);
  }
  return carts.get(cartId) as CartItem[];
}

export function __setMockLatency(milliseconds: number): void {
  latencyMs = Math.max(0, milliseconds);
}

export function __resetMockApi(): void {
  products = PRODUCTS.map((product) => ({ ...product }));
  reviews = seedReviews();
  carts = new Map<string, CartItem[]>();
  orders = [];
  users = [
    {
      id: 'usr-ada',
      name: 'Ada Lovelace',
      email: 'ada@example.com',
      password: 'password123',
      cartId: 'cart-ada',
    },
    {
      id: 'usr-grace',
      name: 'Grace Hopper',
      email: 'grace@example.com',
      password: 'password123',
      cartId: 'cart-grace',
    },
  ];
  sessions = new Map<string, string>();
  idempotentOrders = new Map<string, string>();
  reviewSequence = 100;
  orderSequence = 1000;
  sessionSequence = 1;
  latencyMs = 15;
  activeSessionToken = null;
}

export const api = {
  async listProducts(filters?: Partial<ProductFilters>): Promise<Product[]> {
    await wait();
    const cloned = products.map((product) => ({ ...product, tags: [...product.tags] }));
    if (!filters) {
      return cloned;
    }
    return filterProducts(cloned, {
      category: filters.category ?? ALL_CATEGORIES,
      query: filters.query ?? '',
      inStockOnly: filters.inStockOnly ?? false,
    });
  },

  async getProduct(productId: string): Promise<Product> {
    await wait();
    const product = findProduct(productId);
    return { ...product, tags: [...product.tags] };
  },

  async listReviews(productId: string): Promise<Review[]> {
    await wait();
    return reviews
      .filter((review) => review.productId === productId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((review) => ({ ...review }));
  },

  async addReview(
    productId: string,
    input: { author: string; rating: number; body: string; website?: string },
  ): Promise<Review> {
    await wait();
    findProduct(productId);
    const author = input.author.trim();
    const body = input.body.trim();
    const website = input.website?.trim();
    if (!author || !body) {
      throw new ApiError('Please add your name and a few words about the product.', 422);
    }
    const rating = Math.min(5, Math.max(1, Math.round(input.rating)));
    const review: Review = {
      id: `rev-${reviewSequence++}`,
      productId,
      author,
      rating,
      body,
      ...(website ? { website } : {}),
      createdAt: new Date().toISOString(),
    };
    reviews = [review, ...reviews];
    return { ...review };
  },

  async getCart(cartId: string): Promise<CartItem[]> {
    await wait();
    return cloneItems(cartFor(cartId));
  },

  async addToCart(cartId: string, productId: string, quantity: number): Promise<CartItem[]> {
    await wait();
    const product = findProduct(productId);
    if (!Number.isFinite(quantity) || quantity < 1) {
      throw new ApiError('Choose at least one item.', 422);
    }
    const items = cartFor(cartId);
    const existing = items.find((item) => item.productId === productId);
    const nextQuantity = (existing?.quantity ?? 0) + quantity;
    if (nextQuantity > product.stock) {
      throw new ApiError('That is more than we have in stock.', 409);
    }
    if (existing) {
      existing.quantity = nextQuantity;
    } else {
      items.push({
        productId,
        name: product.name,
        priceCents: product.priceCents,
        quantity,
        maxQuantity: product.maxQuantity,
      });
    }
    return cloneItems(items);
  },

  async updateCartItem(cartId: string, productId: string, quantity: number): Promise<CartItem[]> {
    await wait();
    const product = findProduct(productId);
    if (!Number.isFinite(quantity) || quantity < 1) {
      throw new ApiError('Choose at least one item.', 422);
    }
    if (quantity > product.stock) {
      throw new ApiError('That is more than we have in stock.', 409);
    }
    const items = cartFor(cartId);
    const existing = items.find((item) => item.productId === productId);
    if (!existing) {
      throw new ApiError('That item is not in your cart.', 404);
    }
    existing.quantity = quantity;
    return cloneItems(items);
  },

  async removeFromCart(cartId: string, productId: string): Promise<CartItem[]> {
    await wait();
    const items = cartFor(cartId).filter((item) => item.productId !== productId);
    carts.set(cartId, items);
    return cloneItems(items);
  },

  async clearCart(cartId: string): Promise<CartItem[]> {
    await wait();
    carts.set(cartId, []);
    return [];
  },

  async login(email: string, password: string): Promise<Session> {
    await wait();
    const account = users.find(
      (candidate) => candidate.email.toLowerCase() === email.trim().toLowerCase(),
    );
    if (!account || account.password !== password) {
      throw new ApiError('That email and password combination did not work.', 401);
    }
    const token = `sess_${sessionSequence++}_${account.id}`;
    sessions.set(token, account.id);
    activeSessionToken = token;
    return { token, user: toUser(account) };
  },

  async register(name: string, email: string, password: string): Promise<Session> {
    await wait();
    const normalizedEmail = email.trim().toLowerCase();
    if (users.some((candidate) => candidate.email.toLowerCase() === normalizedEmail)) {
      throw new ApiError('An account with this email already exists.', 409);
    }
    if (!name.trim() || !normalizedEmail || password.length < 8) {
      throw new ApiError('Please complete every field with a password of at least 8 characters.', 422);
    }
    const account: Account = {
      id: `usr-${users.length + 1}`,
      name: name.trim(),
      email: normalizedEmail,
      password,
      cartId: `cart-${normalizedEmail}`,
    };
    users = [...users, account];
    const token = `sess_${sessionSequence++}_${account.id}`;
    sessions.set(token, account.id);
    activeSessionToken = token;
    return { token, user: toUser(account) };
  },

  async validateDiscount(code: string): Promise<Discount> {
    await wait();
    const normalized = code.trim().toUpperCase();
    const match = DISCOUNTS.find((discount) => discount.code === normalized);
    if (!match) {
      throw new ApiError('That discount code is not valid.', 404);
    }
    return { ...match };
  },

  async createOrder(draft: OrderDraft, idempotencyKey?: string): Promise<Order> {
    if (idempotencyKey) {
      const existingId = idempotentOrders.get(idempotencyKey);
      if (existingId) {
        const existing = orders.find((order) => order.id === existingId);
        if (existing) {
          return cloneOrder(existing);
        }
      }
    }
    await wait();
    if (draft.items.length === 0) {
      throw new ApiError('Your cart is empty.', 422);
    }
    const order: Order = {
      id: `ord-${orderSequence++}`,
      userId: draft.userId ?? null,
      items: cloneItems(draft.items),
      address: { ...draft.address },
      shippingMethod: draft.shippingMethod,
      subtotalCents: draft.subtotalCents,
      discountCents: draft.discountCents,
      shippingCents: draft.shippingCents,
      taxCents: draft.taxCents,
      totalCents: draft.totalCents,
      status: 'confirmed',
      createdAt: new Date().toISOString(),
    };
    orders = [order, ...orders];
    if (idempotencyKey) {
      idempotentOrders.set(idempotencyKey, order.id);
    }
    return cloneOrder(order);
  },

  async getOrder(orderId: string, sessionToken?: string): Promise<Order> {
    await wait();
    const order = orders.find((candidate) => candidate.id === orderId);
    if (!order) {
      throw new ApiError('Order not found.', 404);
    }
    const token = sessionToken ?? activeSessionToken;
    const userId = token ? (sessions.get(token) ?? null) : null;
    if (order.userId && order.userId !== userId) {
      // Do not disclose that the order exists to a different user.
      throw new ApiError('Order not found.', 404);
    }
    return cloneOrder(order);
  },

  async listOrders(sessionToken?: string): Promise<Order[]> {
    await wait();
    const token = sessionToken ?? activeSessionToken;
    const userId = token ? (sessions.get(token) ?? null) : null;
    if (!userId) {
      return [];
    }
    return orders.filter((order) => order.userId === userId).map(cloneOrder);
  },
};

export type StorefrontApi = typeof api;

export function addressSummary(address: Address): string {
  return [address.street, address.city, address.region, address.postcode]
    .filter(Boolean)
    .join(', ');
}
