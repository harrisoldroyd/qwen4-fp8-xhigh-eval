import type { Product } from '../api/types';

export type SortOption = 'featured' | 'price-asc' | 'price-desc' | 'name';

export const SORT_OPTIONS: { value: SortOption; label: string }[] = [
  { value: 'featured', label: 'Featured' },
  { value: 'price-asc', label: 'Price: low to high' },
  { value: 'price-desc', label: 'Price: high to low' },
  { value: 'name', label: 'Name: A to Z' },
];

export function sortProducts(products: Product[], sort: SortOption): Product[] {
  const next = [...products];
  switch (sort) {
    case 'price-asc':
      return next.sort((a, b) => a.priceCents - b.priceCents);
    case 'price-desc':
      return next.sort((a, b) => b.priceCents - a.priceCents);
    case 'name':
      return next.sort((a, b) => a.name.localeCompare(b.name));
    case 'featured':
    default:
      return next.sort((a, b) => b.rating - a.rating || a.name.localeCompare(b.name));
  }
}
