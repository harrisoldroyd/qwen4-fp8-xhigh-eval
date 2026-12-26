import { render } from '@testing-library/react';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router-dom';
import type { CartItem } from '../src/api/types';
import { PRODUCTS } from '../src/api/fixtures';
import { api } from '../src/api/client';
import { AuthProvider } from '../src/state/AuthProvider';
import { CartProvider } from '../src/state/CartProvider';

export function productFixture(productId: string) {
  const product = PRODUCTS.find((candidate) => candidate.id === productId);
  if (!product) {
    throw new Error(`Unknown fixture product: ${productId}`);
  }
  return { ...product, tags: [...product.tags] };
}

export function cartItem(productId: string, quantity = 1): CartItem {
  const product = productFixture(productId);
  return {
    productId: product.id,
    name: product.name,
    priceCents: product.priceCents,
    quantity,
    maxQuantity: product.maxQuantity,
  };
}

interface RenderOptions {
  initialItems?: CartItem[];
  route?: string;
}

export function renderWithCart(ui: ReactElement, options: RenderOptions = {}) {
  const { initialItems = [], route = '/' } = options;
  return render(
    <MemoryRouter initialEntries={[route]}>
      <AuthProvider>
        <CartProvider initialItems={initialItems}>{ui}</CartProvider>
      </AuthProvider>
    </MemoryRouter>,
  );
}

export async function seedGuestCart(items: CartItem[], cartId = 'guest') {
  for (const item of items) {
    await api.addToCart(cartId, item.productId, item.quantity);
  }
}

export function renderPlain(ui: ReactElement, route = '/') {
  return render(<MemoryRouter initialEntries={[route]}>{ui}</MemoryRouter>);
}
