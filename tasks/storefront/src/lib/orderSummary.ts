import type { CartItem, ShippingMethod } from '../api/types';
import { subtotalCents, taxCentsFor } from './pricing';

export const SHIPPING_RATES: Record<ShippingMethod, number> = {
  standard: 599,
  express: 1499,
};

export const SHIPPING_LABELS: Record<ShippingMethod, string> = {
  standard: 'Standard delivery',
  express: 'Express delivery',
};

export interface OrderSummary {
  subtotalCents: number;
  discountCents: number;
  shippingCents: number;
  taxCents: number;
  totalCents: number;
}

export function summarizeOrder(
  items: CartItem[],
  discountCents: number,
  shippingMethod: ShippingMethod,
): OrderSummary {
  const subtotal = subtotalCents(items);
  const shipping = SHIPPING_RATES[shippingMethod];
  const taxable = Math.max(0, subtotal - discountCents);
  const tax = taxCentsFor(taxable);
  const total = taxable + tax + shipping;
  return {
    subtotalCents: subtotal,
    discountCents,
    shippingCents: shipping,
    taxCents: tax,
    totalCents: total,
  };
}
