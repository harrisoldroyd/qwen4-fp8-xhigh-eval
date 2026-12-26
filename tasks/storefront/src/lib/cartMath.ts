import type { CartItem, Product } from '../api/types';
import { subtotalCents } from './pricing';
import { clampQuantity } from './quantity';

export { subtotalCents };

export function toCartItem(product: Product, quantity: number): CartItem {
  return {
    productId: product.id,
    name: product.name,
    priceCents: product.priceCents,
    quantity: clampQuantity(quantity, product.maxQuantity),
    maxQuantity: product.maxQuantity,
  };
}

export function mergeCartItems(current: CartItem[], incoming: CartItem[]): CartItem[] {
  const merged = new Map<string, CartItem>();
  for (const item of [...current, ...incoming]) {
    const existing = merged.get(item.productId);
    if (existing) {
      merged.set(item.productId, {
        ...existing,
        quantity: clampQuantity(existing.quantity + item.quantity, item.maxQuantity),
      });
    } else {
      merged.set(item.productId, { ...item });
    }
  }
  return Array.from(merged.values());
}
