import type { Product } from '../../api/types';

export interface WishlistItem {
  productId: string;
  name: string;
  priceCents: number;
  category: string | null;
  accent: string;
  savedAt: string;
}

const STORAGE_PREFIX = 'northwind.wishlist.';

export function wishlistScopeKey(userId: string | null | undefined): string {
  return `${STORAGE_PREFIX}${userId ? userId : 'guest'}`;
}

export function toWishlistItem(product: Product, now = new Date().toISOString()): WishlistItem {
  return {
    productId: product.id,
    name: product.name,
    priceCents: product.priceCents,
    category: product.category,
    accent: product.accent,
    savedAt: now,
  };
}

function isValidWishlistItem(candidate: unknown): candidate is WishlistItem {
  if (!candidate || typeof candidate !== 'object') {
    return false;
  }
  const value = candidate as Record<string, unknown>;
  return (
    typeof value.productId === 'string' &&
    value.productId.length > 0 &&
    typeof value.name === 'string' &&
    typeof value.priceCents === 'number' &&
    Number.isFinite(value.priceCents) &&
    typeof value.accent === 'string' &&
    typeof value.savedAt === 'string'
  );
}

export function loadWishlist(userId: string | null | undefined): WishlistItem[] {
  try {
    const raw = window.localStorage.getItem(wishlistScopeKey(userId));
    if (!raw) {
      return [];
    }
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed.filter(isValidWishlistItem);
  } catch {
    return [];
  }
}

export function saveWishlist(userId: string | null | undefined, items: WishlistItem[]): void {
  try {
    window.localStorage.setItem(wishlistScopeKey(userId), JSON.stringify(items));
  } catch {
    // Ignore storage errors in private browsing or restricted environments.
  }
}

export function clearStoredWishlist(userId: string | null | undefined): void {
  try {
    window.localStorage.removeItem(wishlistScopeKey(userId));
  } catch {
    // Ignore storage errors.
  }
}

export function mergeWishlists(primary: WishlistItem[], incoming: WishlistItem[]): WishlistItem[] {
  const byId = new Map<string, WishlistItem>();
  for (const item of primary) {
    byId.set(item.productId, item);
  }
  for (const item of incoming) {
    if (!byId.has(item.productId)) {
      byId.set(item.productId, item);
    }
  }
  return Array.from(byId.values()).sort((a, b) => b.savedAt.localeCompare(a.savedAt));
}

export function encodeWishlistShareCode(items: WishlistItem[]): string {
  if (items.length === 0) {
    return '';
  }
  return items.map((item) => encodeURIComponent(item.productId)).join(',');
}

export function decodeWishlistShareCode(code: string): string[] {
  if (!code.trim()) {
    return [];
  }
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const segment of code.split(',')) {
    const trimmed = segment.trim();
    if (!trimmed) {
      continue;
    }
    try {
      const decoded = decodeURIComponent(trimmed);
      if (decoded && !seen.has(decoded)) {
        seen.add(decoded);
        ids.push(decoded);
      }
    } catch {
      // Skip malformed segments.
    }
  }
  return ids;
}
