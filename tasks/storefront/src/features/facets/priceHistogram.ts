import type { Product } from '../../api/types';

export interface PriceRange {
  minCents: number | null;
  maxCents: number | null;
}

export interface PriceBucket {
  id: string;
  label: string;
  minCents: number | null;
  maxCents: number | null;
  count: number;
  ratio: number;
}

export interface PriceDistribution {
  buckets: PriceBucket[];
  minPriceCents: number;
  maxPriceCents: number;
  medianPriceCents: number;
}

interface BucketSpec {
  id: string;
  label: string;
  minCents: number | null;
  maxCents: number | null;
}

export const DEFAULT_PRICE_BUCKETS: BucketSpec[] = [
  { id: 'under-20', label: 'Under $20', minCents: null, maxCents: 1999 },
  { id: '20-40', label: '$20 – $40', minCents: 2000, maxCents: 4000 },
  { id: '40-70', label: '$40 – $70', minCents: 4001, maxCents: 7000 },
  { id: '70-plus', label: '$70+', minCents: 7001, maxCents: null },
];

export const EMPTY_PRICE_RANGE: PriceRange = {
  minCents: null,
  maxCents: null,
};

export function isPriceRangeActive(range: PriceRange): boolean {
  return range.minCents !== null || range.maxCents !== null;
}

export function priceRangesEqual(a: PriceRange, b: PriceRange): boolean {
  return a.minCents === b.minCents && a.maxCents === b.maxCents;
}

export function matchesPriceRange(priceCents: number, range: PriceRange): boolean {
  if (range.minCents !== null && priceCents < range.minCents) {
    return false;
  }
  if (range.maxCents !== null && priceCents > range.maxCents) {
    return false;
  }
  return true;
}

export function computePriceDistribution(products: Product[]): PriceDistribution {
  if (products.length === 0) {
    return {
      buckets: DEFAULT_PRICE_BUCKETS.map((spec) => ({
        ...spec,
        count: 0,
        ratio: 0,
      })),
      minPriceCents: 0,
      maxPriceCents: 0,
      medianPriceCents: 0,
    };
  }

  const prices = products.map((product) => product.priceCents).sort((a, b) => a - b);
  const middle = Math.floor(prices.length / 2);
  const medianPriceCents =
    prices.length % 2 === 1
      ? prices[middle]
      : Math.round((prices[middle - 1] + prices[middle]) / 2);

  const counts = DEFAULT_PRICE_BUCKETS.map((spec) =>
    products.filter((product) => matchesPriceRange(product.priceCents, spec)).length,
  );
  const peak = Math.max(1, ...counts);

  const buckets: PriceBucket[] = DEFAULT_PRICE_BUCKETS.map((spec, index) => ({
    ...spec,
    count: counts[index],
    ratio: counts[index] / peak,
  }));

  return {
    buckets,
    minPriceCents: prices[0],
    maxPriceCents: prices[prices.length - 1],
    medianPriceCents,
  };
}

export function collectTopTags(products: Product[], limit = 10): { tag: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const product of products) {
    for (const rawTag of product.tags) {
      const tag = rawTag.trim().toLowerCase();
      if (!tag) {
        continue;
      }
      counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
  }
  return Array.from(counts.entries())
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag))
    .slice(0, limit);
}
