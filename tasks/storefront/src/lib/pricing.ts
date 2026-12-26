import type { CartItem } from '../api/types';

export const TAX_RATE = 0.08;

export function lineTotalCents(item: CartItem): number {
  return item.priceCents * item.quantity;
}

export function subtotalCents(items: CartItem[]): number {
  return items.reduce((total, item) => total + lineTotalCents(item), 0);
}

export function discountCentsFor(subtotal: number, percentOff: number): number {
  return Math.round((subtotal * percentOff) / 100);
}

export function cartTotalCents(subtotal: number, discountCents: number): number {
  return Math.max(0, subtotal - discountCents);
}

export function taxCentsFor(taxableCents: number): number {
  return Math.round(taxableCents * TAX_RATE);
}
