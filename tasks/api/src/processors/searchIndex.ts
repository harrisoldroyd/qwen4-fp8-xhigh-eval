import type { Category, Product } from "../types.ts";

export interface SearchQuery {
  q?: string;
  category?: string;
  inStock?: boolean;
  minPrice?: number;
  maxPrice?: number;
  sort?: "relevance" | "price_asc" | "price_desc" | "name" | "newest";
  page?: number;
  limit?: number;
}

export interface SearchHit {
  product: Product;
  score: number;
  available: number;
  matchedTerms: string[];
}

export interface SearchFacets {
  categories: Array<{ categoryId: string | null; count: number }>;
  priceBuckets: Array<{ label: string; min: number; max: number | null; count: number }>;
  inStockCount: number;
  outOfStockCount: number;
}

export interface SearchResponse {
  items: SearchHit[];
  total: number;
  page: number;
  limit: number;
  pages: number;
  query: string;
  facets: SearchFacets;
  suggestions: string[];
  cacheHit: boolean;
}

interface IndexedDocument {
  product: Product;
  nameTokens: string[];
  descriptionTokens: string[];
  categoryTokens: string[];
  termFrequencies: Map<string, number>;
  length: number;
  rawTerms: Set<string>;
}

const STOP_WORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "by",
  "for",
  "from",
  "has",
  "in",
  "is",
  "it",
  "of",
  "on",
  "or",
  "that",
  "the",
  "this",
  "to",
  "with",
]);

const BM25_K1 = 1.2;
const BM25_B = 0.75;
const NAME_FIELD_BOOST = 3;
const CATEGORY_FIELD_BOOST = 2;
const DESCRIPTION_FIELD_BOOST = 1;

export function stemToken(token: string): string {
  if (token.length <= 3) return token;
  if (token.endsWith("ies") && token.length > 4) {
    return `${token.slice(0, -3)}y`;
  }
  if (token.endsWith("ing") && token.length > 5) {
    return token.slice(0, -3);
  }
  if (token.endsWith("ed") && token.length > 4) {
    return token.slice(0, -2);
  }
  if (token.endsWith("es") && token.length > 4) {
    return token.slice(0, -2);
  }
  if (token.endsWith("s") && !token.endsWith("ss") && token.length > 3) {
    return token.slice(0, -1);
  }
  return token;
}

export function tokenizeText(text: string): string[] {
  const normalized = text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
  const rawTokens = normalized.split(/[^a-z0-9]+/).filter(Boolean);
  const tokens: string[] = [];
  for (const raw of rawTokens) {
    if (STOP_WORDS.has(raw)) continue;
    tokens.push(stemToken(raw));
  }
  return tokens;
}

function extractRawTerms(text: string): string[] {
  return text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length >= 2 && !STOP_WORDS.has(token));
}

export class ProductSearchIndex {
  private readonly documents = new Map<string, IndexedDocument>();
  private readonly invertedIndex = new Map<string, Set<string>>();
  private readonly categoryNames = new Map<string, string>();
  private readonly queryCache = new Map<string, Omit<SearchResponse, "cacheHit">>();
  private readonly maxCacheEntries: number;
  private totalDocumentLength = 0;

  constructor(options: { maxCacheEntries?: number } = {}) {
    this.maxCacheEntries = Math.max(16, options.maxCacheEntries ?? 128);
  }

  registerCategory(category: Category): void {
    this.categoryNames.set(category.id, category.name);
    for (const doc of this.documents.values()) {
      if (doc.product.categoryId === category.id) {
        this.upsertProduct(doc.product);
      }
    }
    this.queryCache.clear();
  }

  rebuild(products: Product[], categories: Category[] = []): void {
    this.documents.clear();
    this.invertedIndex.clear();
    this.queryCache.clear();
    this.totalDocumentLength = 0;

    for (const category of categories) {
      this.categoryNames.set(category.id, category.name);
    }
    for (const product of products) {
      this.upsertProduct(product);
    }
  }

  upsertProduct(product: Product): void {
    this.removeProduct(product.id);

    const cloned = structuredClone(product);
    const categoryName = cloned.categoryId ? this.categoryNames.get(cloned.categoryId) ?? "" : "";
    const nameTokens = tokenizeText(cloned.name);
    const descriptionTokens = tokenizeText(cloned.description);
    const categoryTokens = tokenizeText(categoryName);

    const termFrequencies = new Map<string, number>();
    const addTerms = (tokens: string[], weight: number): void => {
      for (const token of tokens) {
        termFrequencies.set(token, (termFrequencies.get(token) ?? 0) + weight);
      }
    };

    addTerms(nameTokens, NAME_FIELD_BOOST);
    addTerms(categoryTokens, CATEGORY_FIELD_BOOST);
    addTerms(descriptionTokens, DESCRIPTION_FIELD_BOOST);

    let docLength = 0;
    for (const [term, frequency] of termFrequencies.entries()) {
      docLength += frequency;
      let postings = this.invertedIndex.get(term);
      if (!postings) {
        postings = new Set<string>();
        this.invertedIndex.set(term, postings);
      }
      postings.add(cloned.id);
    }

    const rawTerms = new Set<string>([
      ...extractRawTerms(cloned.name),
      ...extractRawTerms(categoryName),
      ...extractRawTerms(cloned.description),
    ]);

    this.documents.set(cloned.id, {
      product: cloned,
      nameTokens,
      descriptionTokens,
      categoryTokens,
      termFrequencies,
      length: Math.max(1, docLength),
      rawTerms,
    });
    this.totalDocumentLength += Math.max(1, docLength);
    this.queryCache.clear();
  }

  removeProduct(productId: string): void {
    const existing = this.documents.get(productId);
    if (!existing) return;
    this.totalDocumentLength = Math.max(0, this.totalDocumentLength - existing.length);
    for (const term of existing.termFrequencies.keys()) {
      const postings = this.invertedIndex.get(term);
      if (!postings) continue;
      postings.delete(productId);
      if (postings.size === 0) {
        this.invertedIndex.delete(term);
      }
    }
    this.documents.delete(productId);
    this.queryCache.clear();
  }

  search(query: SearchQuery): SearchResponse {
    const normalizedQuery = query.q?.trim() ?? "";
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(50, Math.max(1, query.limit ?? 10));
    const category = query.category?.trim() ?? "";
    const sort = query.sort ?? (normalizedQuery ? "relevance" : "newest");

    const cacheKey = this.buildCacheKey({
      q: normalizedQuery.toLowerCase(),
      category,
      inStock: query.inStock === true,
      minPrice: query.minPrice,
      maxPrice: query.maxPrice,
      sort,
      page,
      limit,
    });

    const cached = this.queryCache.get(cacheKey);
    if (cached) {
      // Refresh LRU position
      this.queryCache.delete(cacheKey);
      this.queryCache.set(cacheKey, cached);
      return { ...structuredClone(cached), cacheHit: true };
    }

    const queryTokens = tokenizeText(normalizedQuery);
    const candidateDocs = this.collectCandidates(queryTokens);

    const scoredHits: SearchHit[] = [];
    for (const doc of candidateDocs) {
      if (!this.matchesFilters(doc.product, category, query.minPrice, query.maxPrice, query.inStock)) {
        continue;
      }
      const { score, matchedTerms } =
        queryTokens.length > 0
          ? this.scoreDocument(doc, queryTokens)
          : { score: 1, matchedTerms: [] };
      const available = Math.max(0, doc.product.stockOnHand - doc.product.reserved);
      scoredHits.push({
        product: structuredClone(doc.product),
        score: Number(score.toFixed(4)),
        available,
        matchedTerms,
      });
    }

    const facets = this.buildFacets(scoredHits);
    this.sortHits(scoredHits, sort);

    const total = scoredHits.length;
    const offset = (page - 1) * limit;
    const paged = scoredHits.slice(offset, offset + limit);
    const suggestions = this.suggestTerms(normalizedQuery, 5);

    const payload: Omit<SearchResponse, "cacheHit"> = {
      items: paged,
      total,
      page,
      limit,
      pages: Math.max(1, Math.ceil(total / limit)),
      query: normalizedQuery,
      facets,
      suggestions,
    };

    this.storeInCache(cacheKey, payload);
    return { ...structuredClone(payload), cacheHit: false };
  }

  suggestTerms(prefixInput: string, limit = 5): string[] {
    const trimmed = prefixInput.trim().toLowerCase();
    if (!trimmed) return [];
    const tokens = trimmed.split(/[^a-z0-9]+/).filter(Boolean);
    const lastToken = tokens[tokens.length - 1];
    if (!lastToken || lastToken.length < 2) return [];

    const counts = new Map<string, number>();
    for (const doc of this.documents.values()) {
      for (const term of doc.rawTerms) {
        if (term.startsWith(lastToken) && term !== lastToken) {
          counts.set(term, (counts.get(term) ?? 0) + 1);
        }
      }
    }

    return [...counts.entries()]
      .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
      .slice(0, limit)
      .map(([term]) => term);
  }

  stats(): {
    indexedProducts: number;
    vocabularySize: number;
    cacheEntries: number;
    averageDocumentLength: number;
  } {
    const count = this.documents.size;
    return {
      indexedProducts: count,
      vocabularySize: this.invertedIndex.size,
      cacheEntries: this.queryCache.size,
      averageDocumentLength: count > 0 ? Number((this.totalDocumentLength / count).toFixed(2)) : 0,
    };
  }

  private collectCandidates(queryTokens: string[]): IndexedDocument[] {
    if (queryTokens.length === 0) {
      return [...this.documents.values()];
    }

    const candidateIds = new Set<string>();
    for (const token of queryTokens) {
      const exactPostings = this.invertedIndex.get(token);
      if (exactPostings) {
        for (const id of exactPostings) candidateIds.add(id);
      }
      if (token.length >= 3) {
        for (const [indexedTerm, postings] of this.invertedIndex.entries()) {
          if (indexedTerm.startsWith(token)) {
            for (const id of postings) candidateIds.add(id);
          }
        }
      }
    }

    const docs: IndexedDocument[] = [];
    for (const id of candidateIds) {
      const doc = this.documents.get(id);
      if (doc) docs.push(doc);
    }
    return docs;
  }

  private matchesFilters(
    product: Product,
    category: string,
    minPrice: number | undefined,
    maxPrice: number | undefined,
    inStock: boolean | undefined,
  ): boolean {
    if (category && category !== "all") {
      if (category === "uncategorized") {
        if (product.categoryId !== null) return false;
      } else if (product.categoryId !== category) {
        return false;
      }
    }
    if (typeof minPrice === "number" && Number.isFinite(minPrice) && product.price < minPrice) {
      return false;
    }
    if (typeof maxPrice === "number" && Number.isFinite(maxPrice) && product.price > maxPrice) {
      return false;
    }
    if (inStock === true) {
      const available = product.stockOnHand - product.reserved;
      if (available <= 0) return false;
    }
    return true;
  }

  private scoreDocument(
    doc: IndexedDocument,
    queryTokens: string[],
  ): { score: number; matchedTerms: string[] } {
    const docCount = Math.max(1, this.documents.size);
    const avgDocLength = Math.max(1, this.totalDocumentLength / docCount);
    let totalScore = 0;
    const matched = new Set<string>();

    for (const token of queryTokens) {
      let tf = doc.termFrequencies.get(token) ?? 0;
      let df = this.invertedIndex.get(token)?.size ?? 0;

      if (tf === 0 && token.length >= 3) {
        for (const [term, freq] of doc.termFrequencies.entries()) {
          if (term.startsWith(token)) {
            tf += freq * 0.65;
            df = Math.max(df, this.invertedIndex.get(term)?.size ?? 1);
          }
        }
      }

      if (tf <= 0) continue;
      matched.add(token);
      const idf = Math.log(1 + (docCount - df + 0.5) / (df + 0.5));
      const numerator = tf * (BM25_K1 + 1);
      const denominator = tf + BM25_K1 * (1 - BM25_B + BM25_B * (doc.length / avgDocLength));
      totalScore += idf * (numerator / denominator);
    }

    return { score: totalScore, matchedTerms: [...matched] };
  }

  private buildFacets(hits: SearchHit[]): SearchFacets {
    const categoryCounts = new Map<string, { categoryId: string | null; count: number }>();
    const priceBuckets = [
      { label: "under_25", min: 0, max: 25, count: 0 },
      { label: "25_to_75", min: 25, max: 75, count: 0 },
      { label: "75_to_150", min: 75, max: 150, count: 0 },
      { label: "150_plus", min: 150, max: null, count: 0 },
    ];
    let inStockCount = 0;
    let outOfStockCount = 0;

    for (const hit of hits) {
      const catKey = hit.product.categoryId ?? "__uncategorized__";
      const existing = categoryCounts.get(catKey);
      if (existing) {
        existing.count += 1;
      } else {
        categoryCounts.set(catKey, { categoryId: hit.product.categoryId, count: 1 });
      }

      const price = hit.product.price;
      for (const bucket of priceBuckets) {
        if (price >= bucket.min && (bucket.max === null || price < bucket.max)) {
          bucket.count += 1;
          break;
        }
      }

      if (hit.available > 0) inStockCount += 1;
      else outOfStockCount += 1;
    }

    return {
      categories: [...categoryCounts.values()].sort((left, right) => right.count - left.count),
      priceBuckets,
      inStockCount,
      outOfStockCount,
    };
  }

  private sortHits(hits: SearchHit[], sort: NonNullable<SearchQuery["sort"]>): void {
    if (sort === "price_asc") {
      hits.sort((left, right) => left.product.price - right.product.price);
    } else if (sort === "price_desc") {
      hits.sort((left, right) => right.product.price - left.product.price);
    } else if (sort === "name") {
      hits.sort((left, right) => left.product.name.localeCompare(right.product.name));
    } else if (sort === "newest") {
      hits.sort((left, right) => right.product.createdAt.localeCompare(left.product.createdAt));
    } else {
      hits.sort(
        (left, right) =>
          right.score - left.score ||
          right.product.createdAt.localeCompare(left.product.createdAt),
      );
    }
  }

  private buildCacheKey(params: {
    q: string;
    category: string;
    inStock: boolean;
    minPrice: number | undefined;
    maxPrice: number | undefined;
    sort: string;
    page: number;
    limit: number;
  }): string {
    return JSON.stringify([
      params.q,
      params.category,
      params.inStock,
      params.minPrice ?? null,
      params.maxPrice ?? null,
      params.sort,
      params.page,
      params.limit,
    ]);
  }

  private storeInCache(key: string, value: Omit<SearchResponse, "cacheHit">): void {
    this.queryCache.set(key, structuredClone(value));
    if (this.queryCache.size > this.maxCacheEntries) {
      const oldestKey = this.queryCache.keys().next().value;
      if (oldestKey !== undefined) {
        this.queryCache.delete(oldestKey);
      }
    }
  }
}
