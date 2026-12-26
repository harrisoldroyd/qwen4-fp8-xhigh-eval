import { ALL_CATEGORIES, type ProductFilters } from '../../lib/filtering';
import type { SortOption } from '../../lib/sorting';
import { EMPTY_PRICE_RANGE, type PriceRange } from './priceHistogram';

export interface CatalogueFacetState {
  filters: ProductFilters;
  sort: SortOption;
  priceRange: PriceRange;
  minRating: number;
  tag: string | null;
}

export interface PageSlice<T> {
  pageItems: T[];
  page: number;
  totalPages: number;
  totalItems: number;
  startOffset: number;
  endOffset: number;
}

export const DEFAULT_PAGE_SIZE = 6;

const VALID_SORTS = new Set<SortOption>(['featured', 'price-asc', 'price-desc', 'name']);

export const DEFAULT_FACET_STATE: CatalogueFacetState = {
  filters: {
    category: ALL_CATEGORIES,
    query: '',
    inStockOnly: false,
  },
  sort: 'featured',
  priceRange: EMPTY_PRICE_RANGE,
  minRating: 0,
  tag: null,
};

function parseOptionalInt(raw: string | null): number | null {
  if (raw === null || raw.trim() === '') {
    return null;
  }
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function parseMinRating(raw: string | null): number {
  if (!raw) {
    return 0;
  }
  const parsed = Number.parseFloat(raw);
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 5) {
    return 0;
  }
  return Math.round(parsed * 10) / 10;
}

export function parseFilterParams(params: URLSearchParams): CatalogueFacetState {
  const category = params.get('category')?.trim() || ALL_CATEGORIES;
  const query = params.get('q') ?? '';
  const inStockOnly = params.get('stock') === '1';
  const rawSort = params.get('sort') as SortOption | null;
  const sort: SortOption = rawSort && VALID_SORTS.has(rawSort) ? rawSort : 'featured';
  const minCents = parseOptionalInt(params.get('min'));
  const maxCents = parseOptionalInt(params.get('max'));
  const minRating = parseMinRating(params.get('rating'));
  const rawTag = params.get('tag')?.trim().toLowerCase() ?? '';

  return {
    filters: {
      category,
      query,
      inStockOnly,
    },
    sort,
    priceRange: {
      minCents,
      maxCents,
    },
    minRating,
    tag: rawTag || null,
  };
}

export function parsePageParam(params: URLSearchParams): number {
  const raw = params.get('page');
  if (!raw) {
    return 1;
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 1) {
    return 1;
  }
  return parsed;
}

/**
 * Merges active catalogue filter selections into existing URL search parameters
 * while preserving unrelated query parameters such as referral or tracking tags.
 */
export function mergeFilterParams(
  currentParams: URLSearchParams,
  next: CatalogueFacetState,
): URLSearchParams {
  const merged = new URLSearchParams(currentParams);

  if (next.filters.query.trim()) {
    merged.set('q', next.filters.query);
  } else {
    merged.delete('q');
  }

  if (next.filters.category && next.filters.category !== ALL_CATEGORIES) {
    merged.set('category', next.filters.category);
  } else {
    merged.delete('category');
  }

  if (next.filters.inStockOnly) {
    merged.set('stock', '1');
  } else {
    merged.delete('stock');
  }

  if (next.sort !== 'featured') {
    merged.set('sort', next.sort);
  } else {
    merged.delete('sort');
  }

  if (next.priceRange.minCents !== null) {
    merged.set('min', String(next.priceRange.minCents));
  } else {
    merged.delete('min');
  }

  if (next.priceRange.maxCents !== null) {
    merged.set('max', String(next.priceRange.maxCents));
  } else {
    merged.delete('max');
  }

  if (next.minRating > 0) {
    merged.set('rating', String(next.minRating));
  } else {
    merged.delete('rating');
  }

  if (next.tag) {
    merged.set('tag', next.tag);
  } else {
    merged.delete('tag');
  }

  return merged;
}

export function withPageParam(currentParams: URLSearchParams, page: number): URLSearchParams {
  const next = new URLSearchParams(currentParams);
  if (page > 1) {
    next.set('page', String(Math.floor(page)));
  } else {
    next.delete('page');
  }
  return next;
}

export function paginateSlice<T>(
  items: T[],
  page: number,
  pageSize = DEFAULT_PAGE_SIZE,
): PageSlice<T> {
  const safeSize = Math.max(1, Math.floor(pageSize));
  const totalItems = items.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / safeSize));
  const safePage = Math.max(1, Math.floor(page));
  const startIndex = (safePage - 1) * safeSize;
  const pageItems = items.slice(startIndex, startIndex + safeSize);

  return {
    pageItems,
    page: safePage,
    totalPages,
    totalItems,
    startOffset: pageItems.length === 0 ? 0 : startIndex + 1,
    endOffset: startIndex + pageItems.length,
  };
}
