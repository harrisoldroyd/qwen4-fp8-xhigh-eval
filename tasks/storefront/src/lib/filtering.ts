import type { Product } from '../api/types';

export const ALL_CATEGORIES = 'all';

export interface ProductFilters {
  category: string;
  query: string;
  inStockOnly: boolean;
}

export function filterProducts(products: Product[], filters: ProductFilters): Product[] {
  const query = filters.query.trim().toLowerCase();
  return products.filter((product) => {
    if (filters.inStockOnly && product.stock <= 0) {
      return false;
    }
    if (query) {
      const haystack = `${product.name} ${product.tags.join(' ')}`.toLowerCase();
      if (!haystack.includes(query)) {
        return false;
      }
    }
    if (filters.category === ALL_CATEGORIES) {
      return true;
    }
    return product.category === filters.category;
  });
}

export function categoryOptions(products: Product[]): { value: string; label: string }[] {
  const categories = new Set<string>();
  for (const product of products) {
    if (product.category) {
      categories.add(product.category);
    }
  }
  return [
    { value: ALL_CATEGORIES, label: 'All categories' },
    ...Array.from(categories)
      .sort((a, b) => a.localeCompare(b))
      .map((category) => ({
        value: category,
        label: category.charAt(0).toUpperCase() + category.slice(1),
      })),
  ];
}
