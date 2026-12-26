import type { CartItem, ShippingMethod } from '../../api/types';
import { summarizeOrder, type OrderSummary } from '../../lib/orderSummary';
import { resolveShippingZone, type ShippingZoneInfo } from './addressFormatter';

export interface CheckoutQuote {
  cacheKey: string;
  zone: ShippingZoneInfo;
  shippingMethod: ShippingMethod;
  minBusinessDays: number;
  maxBusinessDays: number;
  etaLabel: string;
  estimatedWeightGrams: number;
  summary: OrderSummary;
}

const DEFAULT_ITEM_WEIGHT_GRAMS = 380;
const PACKAGING_TARE_GRAMS = 140;
const quoteCache = new Map<string, CheckoutQuote>();

export function addBusinessDays(startDate: Date, businessDays: number): Date {
  const result = new Date(startDate.getTime());
  let remaining = Math.max(0, Math.floor(businessDays));
  while (remaining > 0) {
    result.setUTCDate(result.getUTCDate() + 1);
    const day = result.getUTCDay();
    if (day !== 0 && day !== 6) {
      remaining -= 1;
    }
  }
  return result;
}

export function formatDeliveryWindow(
  minDays: number,
  maxDays: number,
  referenceDate = new Date(),
): string {
  const earliest = addBusinessDays(referenceDate, minDays);
  const latest = addBusinessDays(referenceDate, maxDays);
  const formatter = new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
  return `${formatter.format(earliest)} – ${formatter.format(latest)}`;
}

export function estimateParcelWeightGrams(items: CartItem[]): number {
  const unitCount = items.reduce((sum, item) => sum + item.quantity, 0);
  if (unitCount <= 0) {
    return 0;
  }
  return PACKAGING_TARE_GRAMS + unitCount * DEFAULT_ITEM_WEIGHT_GRAMS;
}

/**
 * Builds a cache key for shipping & order quote lookups so typing non-rate fields
 * such as name, email or street address does not recompute carrier estimates.
 * Quantities and the discount must be part of the key: the cached quote embeds
 * monetary totals, so reusing it across quantity or discount changes would
 * return stale subtotals/tax/total values.
 */
export function buildQuoteCacheKey(
  items: CartItem[],
  shippingMethod: ShippingMethod,
  country: string,
  discountCents = 0,
): string {
  const skuList = items
    .map((item) => `${item.productId}x${item.quantity}`)
    .sort()
    .join(',');
  return `${country.trim().toUpperCase()}:${shippingMethod}:${discountCents}:${skuList}`;
}

export function resolveShippingQuote(
  items: CartItem[],
  discountCents: number,
  shippingMethod: ShippingMethod,
  country: string,
  referenceDate?: Date,
): CheckoutQuote {
  const cacheKey = buildQuoteCacheKey(items, shippingMethod, country, discountCents);
  const cached = quoteCache.get(cacheKey);
  if (cached && !referenceDate) {
    return cached;
  }

  const zone = resolveShippingZone(country);
  const [minBusinessDays, maxBusinessDays] =
    shippingMethod === 'express' ? zone.expressDays : zone.standardDays;
  const summary = summarizeOrder(items, discountCents, shippingMethod);
  const quote: CheckoutQuote = {
    cacheKey,
    zone,
    shippingMethod,
    minBusinessDays,
    maxBusinessDays,
    etaLabel: formatDeliveryWindow(minBusinessDays, maxBusinessDays, referenceDate),
    estimatedWeightGrams: estimateParcelWeightGrams(items),
    summary,
  };

  if (!referenceDate) {
    quoteCache.set(cacheKey, quote);
  }
  return quote;
}

export function resetShippingQuoteCache(): void {
  quoteCache.clear();
}
