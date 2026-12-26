import type { Product } from '../../api/types';
import { formatCents } from '../../lib/format';

export type SpecHighlight = 'best' | 'neutral';

export interface SpecCell {
  productId: string;
  display: string;
  highlight: SpecHighlight;
}

export interface ComparisonRow {
  key: string;
  label: string;
  allEqual: boolean;
  cells: SpecCell[];
}

export interface ComparisonSummary {
  lowestPriceId: string | null;
  highestRatingId: string | null;
  bestValueId: string | null;
  sharedTags: string[];
  rows: ComparisonRow[];
}

export function computeValueScore(product: Product): number {
  if (product.priceCents <= 0) {
    return 0;
  }
  const dollars = product.priceCents / 100;
  return Math.round(((product.rating * 20) / Math.sqrt(dollars)) * 10) / 10;
}

export function describePriceTier(priceCents: number): string {
  if (priceCents < 2000) {
    return 'Everyday essential';
  }
  if (priceCents <= 5000) {
    return 'Studio staple';
  }
  return 'Heirloom piece';
}

export function describeAvailability(stock: number): string {
  if (stock <= 0) {
    return 'Out of stock';
  }
  if (stock <= 7) {
    return `Low stock (${stock} left)`;
  }
  return `In stock (${stock} available)`;
}

export function findSharedTags(products: Product[]): string[] {
  if (products.length < 2) {
    return [];
  }
  const normalizedSets = products.map(
    (product) => new Set(product.tags.map((tag) => tag.trim().toLowerCase()).filter(Boolean)),
  );
  const first = normalizedSets[0];
  const shared: string[] = [];
  for (const tag of first) {
    if (normalizedSets.every((set) => set.has(tag))) {
      shared.push(tag);
    }
  }
  return shared.sort();
}

function areAllDisplaysEqual(cells: SpecCell[]): boolean {
  if (cells.length <= 1) {
    return true;
  }
  return cells.every((cell) => cell.display === cells[0].display);
}

export function buildComparisonSummary(products: Product[]): ComparisonSummary {
  if (products.length === 0) {
    return {
      lowestPriceId: null,
      highestRatingId: null,
      bestValueId: null,
      sharedTags: [],
      rows: [],
    };
  }

  const minPrice = Math.min(...products.map((product) => product.priceCents));
  const maxRating = Math.max(...products.map((product) => product.rating));
  const scores = products.map((product) => ({
    id: product.id,
    score: computeValueScore(product),
  }));
  const maxScore = Math.max(...scores.map((entry) => entry.score));

  const lowestPriceId = products.find((product) => product.priceCents === minPrice)?.id ?? null;
  const highestRatingId = products.find((product) => product.rating === maxRating)?.id ?? null;
  const bestValueId = scores.find((entry) => entry.score === maxScore)?.id ?? null;

  const priceCells: SpecCell[] = products.map((product) => ({
    productId: product.id,
    display: formatCents(product.priceCents),
    highlight: products.length > 1 && product.priceCents === minPrice ? 'best' : 'neutral',
  }));

  const ratingCells: SpecCell[] = products.map((product) => ({
    productId: product.id,
    display: `${product.rating.toFixed(1)} / 5.0`,
    highlight: products.length > 1 && product.rating === maxRating ? 'best' : 'neutral',
  }));

  const valueCells: SpecCell[] = products.map((product) => {
    const score = computeValueScore(product);
    return {
      productId: product.id,
      display: `${score.toFixed(1)} pts`,
      highlight: products.length > 1 && score === maxScore ? 'best' : 'neutral',
    };
  });

  const tierCells: SpecCell[] = products.map((product) => ({
    productId: product.id,
    display: describePriceTier(product.priceCents),
    highlight: 'neutral',
  }));

  const categoryCells: SpecCell[] = products.map((product) => ({
    productId: product.id,
    display: product.category ?? 'Uncategorised',
    highlight: 'neutral',
  }));

  const stockCells: SpecCell[] = products.map((product) => ({
    productId: product.id,
    display: describeAvailability(product.stock),
    highlight: 'neutral',
  }));

  const maxQtyCells: SpecCell[] = products.map((product) => ({
    productId: product.id,
    display: `Up to ${product.maxQuantity} per order`,
    highlight: 'neutral',
  }));

  const tagCells: SpecCell[] = products.map((product) => ({
    productId: product.id,
    display: product.tags.length > 0 ? product.tags.join(', ') : 'None',
    highlight: 'neutral',
  }));

  const rows: ComparisonRow[] = [
    { key: 'price', label: 'Price', allEqual: areAllDisplaysEqual(priceCells), cells: priceCells },
    {
      key: 'rating',
      label: 'Customer rating',
      allEqual: areAllDisplaysEqual(ratingCells),
      cells: ratingCells,
    },
    {
      key: 'value',
      label: 'Value index',
      allEqual: areAllDisplaysEqual(valueCells),
      cells: valueCells,
    },
    {
      key: 'tier',
      label: 'Collection tier',
      allEqual: areAllDisplaysEqual(tierCells),
      cells: tierCells,
    },
    {
      key: 'category',
      label: 'Category',
      allEqual: areAllDisplaysEqual(categoryCells),
      cells: categoryCells,
    },
    {
      key: 'stock',
      label: 'Availability',
      allEqual: areAllDisplaysEqual(stockCells),
      cells: stockCells,
    },
    {
      key: 'limit',
      label: 'Order limit',
      allEqual: areAllDisplaysEqual(maxQtyCells),
      cells: maxQtyCells,
    },
    {
      key: 'tags',
      label: 'Materials & tags',
      allEqual: areAllDisplaysEqual(tagCells),
      cells: tagCells,
    },
  ];

  return {
    lowestPriceId,
    highestRatingId,
    bestValueId,
    sharedTags: findSharedTags(products),
    rows,
  };
}
