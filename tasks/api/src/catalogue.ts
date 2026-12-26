import type {
  Category,
  Product,
  ProductInput,
  ProductListQuery,
  ProductListResult,
} from "./types.ts";
import type { CategoryRepository, ProductRepository } from "./repositories.ts";
import { NotFoundError, ValidationError } from "./errors.ts";
import { newId, nowIso, roundCurrency, slugify, timestampNow } from "./utils.ts";

export interface CatalogueHooks {
  onProductSynced?: (product: Product) => void;
  onCategoryCreated?: (category: Category) => void;
}

export class CatalogueService {
  private readonly products: ProductRepository;
  private readonly categories: CategoryRepository;
  private readonly hooks: CatalogueHooks;
  private readonly productCache = new Map<string, Product>();
  private readonly pendingCategorySlugs = new Set<string>();
  private productCreateQueue: Promise<unknown> = Promise.resolve();

  constructor(
    products: ProductRepository,
    categories: CategoryRepository,
    hooks: CatalogueHooks = {},
  ) {
    this.products = products;
    this.categories = categories;
    this.hooks = hooks;
  }

  async listCategories(): Promise<Category[]> {
    return this.categories.list();
  }

  async createCategory(name: string): Promise<Category> {
    const trimmed = name.trim();
    if (!trimmed) throw new ValidationError("Category name is required");
    const slug = slugify(trimmed);
    if (this.pendingCategorySlugs.has(slug)) {
      throw new ValidationError("A category with that name already exists");
    }
    this.pendingCategorySlugs.add(slug);
    try {
      const existing = await this.categories.findBySlug(slug);
      if (existing) throw new ValidationError("A category with that name already exists");
      const category: Category = {
        id: newId("cat"),
        name: trimmed,
        slug,
      };
      const created = await this.categories.create(category);
      this.hooks.onCategoryCreated?.(created);
      return created;
    } finally {
      this.pendingCategorySlugs.delete(slug);
    }
  }

  async listProducts(query: ProductListQuery): Promise<ProductListResult> {
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(50, Math.max(1, query.limit ?? 10));
    const category = query.category?.trim() ?? "";
    let items = await this.products.listAll();

    const search = query.search?.trim().toLowerCase() ?? "";
    if (search) {
      items = items.filter(
        (product) =>
          product.name.toLowerCase().includes(search) ||
          product.description.toLowerCase().includes(search),
      );
    }

    if (category && category !== "all") {
      items =
        category === "uncategorized"
          ? items.filter((product) => product.categoryId === null)
          : items.filter((product) => product.categoryId === category);
    }

    if (query.sort === "price_asc" || query.sort === "price_desc") {
      items.sort((left, right) => {
        const comparison = left.price - right.price;
        return query.sort === "price_desc" ? -comparison : comparison;
      });
    } else if (query.sort === "name") {
      items.sort((left, right) => left.name.localeCompare(right.name));
    } else {
      items.sort((left, right) => right.createdAt.localeCompare(left.createdAt));
    }

    const total = items.length;
    const offset = (page - 1) * limit;
    const paged = items.slice(offset, offset + limit);
    return {
      items: paged,
      total,
      page,
      limit,
      pages: Math.max(1, Math.ceil(total / limit)),
    };
  }

  async getProduct(id: string): Promise<Product> {
    const cached = this.productCache.get(id);
    if (cached) return structuredClone(cached);
    const product = await this.products.findById(id);
    if (!product) throw new NotFoundError("Product");
    this.productCache.set(id, structuredClone(product));
    return structuredClone(product);
  }

  async createProduct(input: ProductInput): Promise<Product> {
    const name = input.name?.trim();
    if (!name) throw new ValidationError("Product name is required");
    if (typeof input.price !== "number" || !Number.isFinite(input.price) || input.price <= 0) {
      throw new ValidationError("Product price must be greater than zero");
    }
    if (!Number.isInteger(input.stockOnHand) || input.stockOnHand < 0) {
      throw new ValidationError("Stock on hand must be a non-negative integer");
    }
    if (input.categoryId) {
      const category = await this.categories.findById(input.categoryId);
      if (!category) throw new ValidationError("Category does not exist");
    }

    const createTask = async (): Promise<Product> => {
      const existing = await this.products.listAll();
      const baseSlug = slugify(name) || "product";
      let slug = baseSlug;
      let suffix = 2;
      while (existing.some((product) => product.slug === slug)) {
        slug = `${baseSlug}-${suffix}`;
        suffix += 1;
      }

      const created = nowIso();
      const product: Product = {
        id: newId("prd"),
        name,
        slug,
        description: input.description?.trim() ?? "",
        price: roundCurrency(input.price),
        categoryId: input.categoryId ?? null,
        stockOnHand: input.stockOnHand,
        reserved: 0,
        createdAt: created,
        updatedAt: timestampNow(),
      };
      const persisted = await this.products.create(product);
      this.hooks.onProductSynced?.(persisted);
      return persisted;
    };

    const next = this.productCreateQueue.then(createTask, createTask);
    this.productCreateQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  async updateProduct(id: string, input: Partial<ProductInput>): Promise<Product> {
    const current = await this.products.findById(id);
    if (!current) throw new NotFoundError("Product");

    if (input.price !== undefined) {
      if (typeof input.price !== "number" || !Number.isFinite(input.price) || input.price <= 0) {
        throw new ValidationError("Product price must be greater than zero");
      }
    }
    if (input.stockOnHand !== undefined) {
      if (!Number.isInteger(input.stockOnHand) || input.stockOnHand < 0) {
        throw new ValidationError("Stock on hand must be a non-negative integer");
      }
    }
    if (input.name !== undefined && !input.name.trim()) {
      throw new ValidationError("Product name is required");
    }
    if (input.categoryId !== undefined && input.categoryId !== null) {
      const category = await this.categories.findById(input.categoryId);
      if (!category) throw new ValidationError("Category does not exist");
    }

    this.productCache.delete(id);
    const patch: Partial<Product> = {
      ...(input.name !== undefined ? { name: input.name.trim() } : {}),
      ...(input.description !== undefined ? { description: input.description.trim() } : {}),
      ...(input.price !== undefined ? { price: roundCurrency(input.price) } : {}),
      ...(input.categoryId !== undefined ? { categoryId: input.categoryId } : {}),
      ...(input.stockOnHand !== undefined ? { stockOnHand: input.stockOnHand } : {}),
      updatedAt: timestampNow(),
    };
    const updated = await this.products.update(id, patch);
    if (!updated) throw new NotFoundError("Product");
    this.hooks.onProductSynced?.(updated);
    return updated;
  }

  invalidateProduct(id: string): void {
    this.productCache.delete(id);
  }
}
