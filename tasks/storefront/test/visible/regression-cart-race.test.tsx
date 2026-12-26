import { waitFor } from '@testing-library/react';
import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it } from 'vitest';
import { __setMockLatency, api } from '../../src/api/client';
import { CartProvider, useCart, type CartContextValue } from '../../src/state/CartProvider';
import { AuthProvider } from '../../src/state/AuthProvider';

describe('regression d16: concurrent quantity updates converge', () => {
  beforeEach(() => {
    __setMockLatency(0);
  });

  it('overlapping updateQuantity calls leave state equal to the server cart', async () => {
    await api.addToCart('guest', 'walnut-tray', 1);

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
    // Let the hydration effect adopt the server item before mutating.
    await waitFor(() =>
      expect(
        cart!.items.find((item) => item.productId === 'walnut-tray')?.quantity,
      ).toBe(1),
    );

    // Fire two updates without awaiting; they overlap in flight.
    const first = cart!.updateQuantity('walnut-tray', 2);
    const second = cart!.updateQuantity('walnut-tray', 3);
    await Promise.all([first, second]);

    const server = await api.getCart('guest');
    const serverQty = server.find((item) => item.productId === 'walnut-tray')?.quantity;
    const stateQty = cart!.items.find((item) => item.productId === 'walnut-tray')?.quantity;

    expect(serverQty).toBe(3);
    expect(stateQty).toBe(serverQty);
  });
});
