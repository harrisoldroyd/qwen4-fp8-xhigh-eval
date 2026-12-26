import { waitFor } from '@testing-library/react';
import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it } from 'vitest';
import { __setMockLatency, api } from '../../src/api/client';
import { CartProvider, useCart, type CartContextValue } from '../../src/state/CartProvider';
import { AuthProvider } from '../../src/state/AuthProvider';

describe('regression d11: failed addItem rolls the optimistic item back', () => {
  beforeEach(() => {
    // A short latency keeps the optimistic window observable.
    __setMockLatency(20);
  });

  it('removes the item from state when the server rejects the add', async () => {
    let cart: CartContextValue | undefined;
    function Probe() {
      cart = useCart();
      return null;
    }

    render(
      <MemoryRouter>
        <AuthProvider>
          <CartProvider>
            <Probe />
          </CartProvider>
        </AuthProvider>
      </MemoryRouter>,
    );

    await waitFor(() => expect(cart).toBeDefined());

    // A product the server does not know about: the optimistic ADD_ITEM is
    // dispatched first, then the server rejects with 404. State must return
    // to its pre-add value instead of keeping a phantom item.
    const product = {
      id: 'nonexistent-product',
      name: 'Ghost Piece',
      description: '',
      priceCents: 100,
      category: null,
      maxQuantity: 5,
      stock: 10,
      rating: 1,
      accent: '#000000',
      tags: [] as string[],
    };

    const pending = cart!.addItem(product, 1);

    // While the request is in flight the item is optimistically present.
    await waitFor(
      () =>
        expect(
          cart!.items.find((item) => item.productId === 'nonexistent-product'),
        ).toBeDefined(),
      { interval: 5 },
    );

    const ok = await pending;
    expect(ok).toBe(false);

    await waitFor(() =>
      expect(
        cart!.items.find((item) => item.productId === 'nonexistent-product'),
      ).toBeUndefined(),
    );
    expect(cart!.error).toBe('Product not found.');
  });
});
