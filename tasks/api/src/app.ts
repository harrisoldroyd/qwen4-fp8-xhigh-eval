import type { Server } from "node:http";
import type { Category, DiscountCode, PaymentGateway, Product } from "./types.ts";
import { InMemoryStore } from "./store.ts";
import { createRepositories, type Repositories } from "./repositories.ts";
import { UserService } from "./users.ts";
import { CatalogueService } from "./catalogue.ts";
import { CartService } from "./cart.ts";
import { DiscountService } from "./discounts.ts";
import { InventoryService } from "./inventory.ts";
import { OrderService } from "./orders.ts";
import { PaymentService, SimulatedPaymentGateway } from "./payments.ts";
import { RefundService } from "./refunds.ts";
import { CheckoutService } from "./checkout.ts";
import { ReservationExpiryJob } from "./jobs.ts";
import { DomainEventBus } from "./collectors/eventBus.ts";
import { MetricsCollector } from "./collectors/metricsCollector.ts";
import { AuditLogCollector } from "./collectors/auditLog.ts";
import { InventorySnapshotCollector } from "./collectors/snapshotCollector.ts";
import { AnalyticsProcessor } from "./processors/analyticsProcessor.ts";
import { WebhookProcessor, type WebhookTransport } from "./processors/webhookProcessor.ts";
import { ShippingProcessor } from "./processors/shippingProcessor.ts";
import { ProductSearchIndex } from "./processors/searchIndex.ts";
import { HealthDiagnostics } from "./dashboard/healthDiagnostics.ts";
import { createHttpServer } from "./http.ts";
import { newId, nowIso, roundCurrency, timestampNow } from "./utils.ts";

export interface ApplicationServices {
  users: UserService;
  catalogue: CatalogueService;
  carts: CartService;
  discounts: DiscountService;
  inventory: InventoryService;
  orders: OrderService;
  payments: PaymentService;
  refunds: RefundService;
  checkout: CheckoutService;
  reservationExpiry: ReservationExpiryJob;
  eventBus: DomainEventBus;
  metrics: MetricsCollector;
  auditLog: AuditLogCollector;
  snapshots: InventorySnapshotCollector;
  analytics: AnalyticsProcessor;
  webhooks: WebhookProcessor;
  shipping: ShippingProcessor;
  searchIndex: ProductSearchIndex;
  diagnostics: HealthDiagnostics;
}

export interface ApplicationOptions {
  store?: InMemoryStore;
  paymentGateway?: PaymentGateway;
  webhookTransport?: WebhookTransport;
  now?: () => Date;
  adminKey?: string;
  seed?: boolean;
  reservationJobIntervalMs?: number;
}

export interface Application {
  store: InMemoryStore;
  repositories: Repositories;
  services: ApplicationServices;
  paymentGateway: PaymentGateway;
  adminKey: string;
  server: Server;
  start(port?: number): Promise<string>;
  close(): Promise<void>;
}

interface SeedCategory {
  key: string;
  name: string;
  slug: string;
}

const SEED_CATEGORIES: SeedCategory[] = [
  { key: "audio", name: "Audio", slug: "audio" },
  { key: "electronics", name: "Electronics", slug: "electronics" },
  { key: "home", name: "Home", slug: "home" },
  { key: "accessories", name: "Accessories", slug: "accessories" },
  { key: "apparel", name: "Apparel", slug: "apparel" },
];

const SEED_PRODUCTS: Array<{
  name: string;
  description: string;
  price: number;
  category: string | null;
  stock: number;
}> = [
  {
    name: "Studio Headphones",
    description: "Closed-back monitoring headphones with a detachable cable.",
    price: 129.99,
    category: "audio",
    stock: 25,
  },
  {
    name: "Portable Speaker",
    description: "Compact wireless speaker with a weather-resistant shell.",
    price: 89.5,
    category: "audio",
    stock: 25,
  },
  {
    name: "Mechanical Keyboard",
    description: "Tenkeyless mechanical keyboard with hot-swappable switches.",
    price: 149,
    category: "electronics",
    stock: 25,
  },
  {
    name: "Wireless Mouse",
    description: "Low-profile wireless mouse with a rechargeable battery.",
    price: 39.99,
    category: "electronics",
    stock: 25,
  },
  {
    name: "Desk Lamp",
    description: "Adjustable warm-white desk lamp with a weighted base.",
    price: 42,
    category: "home",
    stock: 25,
  },
  {
    name: "Ceramic Mug",
    description: "Stoneware mug with a matte glaze and a comfortable handle.",
    price: 15,
    category: "home",
    stock: 25,
  },
  {
    name: "USB-C Cable",
    description: "Braided two-metre USB-C charging cable.",
    price: 12.99,
    category: "accessories",
    stock: 25,
  },
  {
    name: "Laptop Stand",
    description: "Aluminium stand that raises a laptop to eye level.",
    price: 64.95,
    category: "accessories",
    stock: 25,
  },
  {
    name: "Canvas Tote",
    description: "Heavy cotton tote with an internal pocket.",
    price: 24,
    category: "apparel",
    stock: 25,
  },
  {
    name: "Wool Beanie",
    description: "Ribbed wool beanie with a folded brim.",
    price: 18,
    category: "apparel",
    stock: 25,
  },
  {
    name: "Dot Grid Notebook",
    description: "A5 dot grid notebook with a lay-flat binding.",
    price: 9.99,
    category: null,
    stock: 25,
  },
  {
    name: "Water Bottle",
    description: "Insulated stainless bottle that keeps drinks cold.",
    price: 21.5,
    category: null,
    stock: 25,
  },
];

async function seedCatalogue(repositories: Repositories): Promise<void> {
  if ((await repositories.products.listAll()).length > 0) return;
  const categoryIds = new Map<string, string>();
  for (const seed of SEED_CATEGORIES) {
    const category: Category = { id: newId("cat"), name: seed.name, slug: seed.slug };
    await repositories.categories.create(category);
    categoryIds.set(seed.key, category.id);
  }

  let offset = 0;
  for (const seed of SEED_PRODUCTS) {
    const created = new Date(Date.now() - offset * 60_000);
    const product: Product = {
      id: newId("prd"),
      name: seed.name,
      slug: seed.name.toLowerCase().replaceAll(" ", "-"),
      description: seed.description,
      price: roundCurrency(seed.price),
      categoryId: seed.category ? categoryIds.get(seed.category) ?? null : null,
      stockOnHand: seed.stock,
      reserved: 0,
      createdAt: nowIso(created),
      updatedAt: timestampNow(created),
    };
    await repositories.products.create(product);
    offset += 1;
  }

  const welcome: DiscountCode = {
    code: "WELCOME10",
    kind: "percentage",
    value: 10,
    minSubtotal: 25,
    expiresAt: null,
    maxUses: 500,
    uses: 0,
    active: true,
    createdAt: nowIso(),
  };
  const saveFive: DiscountCode = {
    code: "SAVE5",
    kind: "fixed",
    value: 5,
    minSubtotal: 30,
    expiresAt: null,
    maxUses: null,
    uses: 0,
    active: true,
    createdAt: nowIso(),
  };
  await repositories.discounts.create(welcome);
  await repositories.discounts.create(saveFive);
}

export async function createApplication(options: ApplicationOptions = {}): Promise<Application> {
  const store = options.store ?? new InMemoryStore();
  const repositories = createRepositories(store);
  const now = options.now ?? (() => new Date());
  const paymentGateway = options.paymentGateway ?? new SimulatedPaymentGateway();
  const adminKey = options.adminKey ?? process.env.ADMIN_KEY ?? "local-admin";

  const eventBus = new DomainEventBus({ now });
  const metrics = new MetricsCollector({ now });
  const auditLog = new AuditLogCollector({ now });
  const webhooks = new WebhookProcessor({ transport: options.webhookTransport, now });
  const searchIndex = new ProductSearchIndex();

  metrics.attachToBus(eventBus);
  auditLog.attachToBus(eventBus);
  webhooks.attachToBus(eventBus);

  const users = new UserService(repositories.users);
  const catalogue = new CatalogueService(repositories.products, repositories.categories, {
    onProductSynced: (product) => searchIndex.upsertProduct(product),
    onCategoryCreated: (category) => searchIndex.registerCategory(category),
  });
  const carts = new CartService(repositories.carts, catalogue);
  const discounts = new DiscountService(repositories.discounts, store, now);
  const inventory = new InventoryService(
    store,
    repositories.products,
    repositories.reservations,
    (productId, product) => {
      catalogue.invalidateProduct(productId);
      // Keep the search index in sync with inventory changes so availability and the
      // inStock filter never go stale after reservations, commits, releases or expiry.
      searchIndex.upsertProduct(product);
    },
    now,
    async (groupId, released) => {
      await discounts.releaseGroupUse(groupId);
      eventBus.publish("inventory.expired", {
        actor: "system",
        resourceType: "reservation_group",
        resourceId: groupId,
        payload: { groupId, released },
      });
    },
  );
  const orders = new OrderService(repositories.orders, inventory);
  const payments = new PaymentService(repositories.payments, paymentGateway);
  const refunds = new RefundService(
    repositories.refunds,
    repositories.orders,
    payments,
    paymentGateway,
  );
  const checkout = new CheckoutService(
    store,
    carts,
    discounts,
    inventory,
    orders,
    payments,
  );
  const reservationExpiry = new ReservationExpiryJob(
    inventory,
    options.reservationJobIntervalMs ?? 30_000,
  );

  const snapshots = new InventorySnapshotCollector(repositories.products, repositories.categories, {
    bus: eventBus,
    now,
  });
  const analytics = new AnalyticsProcessor(
    {
      users: repositories.users,
      orders: repositories.orders,
      products: repositories.products,
      categories: repositories.categories,
      refunds: repositories.refunds,
      carts: repositories.carts,
    },
    { now },
  );
  const shipping = new ShippingProcessor(repositories.products, { now });
  const diagnostics = new HealthDiagnostics(
    {
      store,
      auditLog,
      eventBus,
      metrics,
      webhooks,
      searchIndex,
    },
    { now },
  );

  const services: ApplicationServices = {
    users,
    catalogue,
    carts,
    discounts,
    inventory,
    orders,
    payments,
    refunds,
    checkout,
    reservationExpiry,
    eventBus,
    metrics,
    auditLog,
    snapshots,
    analytics,
    webhooks,
    shipping,
    searchIndex,
    diagnostics,
  };

  const server = createHttpServer({
    users,
    catalogue,
    carts,
    discounts,
    inventory,
    orders,
    payments,
    refunds,
    checkout,
    eventBus,
    metrics,
    auditLog,
    snapshots,
    analytics,
    webhooks,
    shipping,
    searchIndex,
    diagnostics,
    adminKey,
  });

  let started = false;

  const application: Application = {
    store,
    repositories,
    services,
    paymentGateway,
    adminKey,
    server,
    async start(port = 0): Promise<string> {
      if (started) throw new Error("Application is already running");
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, "127.0.0.1", () => {
          server.removeListener("error", reject);
          resolve();
        });
      });
      started = true;
      reservationExpiry.start();
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Server address is unavailable");
      return `http://127.0.0.1:${address.port}`;
    },
    async close(): Promise<void> {
      reservationExpiry.stop();
      if (!started) return;
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
      started = false;
    },
  };

  if (options.seed !== false) {
    await seedCatalogue(repositories);
  }
  const [seededProducts, seededCategories] = await Promise.all([
    repositories.products.listAll(),
    repositories.categories.list(),
  ]);
  searchIndex.rebuild(seededProducts, seededCategories);

  return application;
}
