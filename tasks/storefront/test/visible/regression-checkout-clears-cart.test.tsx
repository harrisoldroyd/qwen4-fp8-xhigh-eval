import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it } from 'vitest';
import { __setMockLatency, api } from '../../src/api/client';
import { CartPage } from '../../src/components/CartPage';
import { CheckoutPage } from '../../src/components/CheckoutPage';
import { OrderStatusPage } from '../../src/components/OrderStatusPage';
import { AuthProvider } from '../../src/state/AuthProvider';
import { CartProvider } from '../../src/state/CartProvider';
import { cartItem } from '../helpers';

describe('regression d17: the server cart is emptied after checkout', () => {
  beforeEach(() => {
    __setMockLatency(0);
  });

  it('does not resurrect purchased items on the next cart load', async () => {
    await api.addToCart('guest', 'aurora-mug', 1);

    const { unmount } = render(
      <MemoryRouter initialEntries={['/checkout']}>
        <AuthProvider>
          <CartProvider initialItems={[cartItem('aurora-mug')]}>
            <Routes>
              <Route path="/checkout" element={<CheckoutPage />} />
              <Route path="/order/:orderId" element={<OrderStatusPage />} />
            </Routes>
          </CartProvider>
        </AuthProvider>
      </MemoryRouter>,
    );

    await screen.findByRole('heading', { name: 'Checkout' });
    const user = userEvent.setup();
    await user.type(screen.getByLabelText('Full name'), 'Ada Lovelace');
    await user.type(screen.getByLabelText('Email'), 'ada@example.com');
    await user.type(screen.getByLabelText('Street address'), '12 Rose Lane');
    await user.type(screen.getByLabelText('City'), 'Bristol');
    await user.type(screen.getByLabelText('Postcode'), 'BS1 4TH');
    await user.click(screen.getByTestId('place-order'));

    await screen.findByRole('heading', { name: /Thanks/ });
    unmount();

    // Let the fire-and-forget server clear land.
    await waitFor(async () => {
      const server = await api.getCart('guest');
      expect(server).toHaveLength(0);
    });

    // A fresh cart load (e.g. after a reload) must show the empty cart, not the
    // purchased items coming back from the server.
    render(
      <MemoryRouter initialEntries={['/cart']}>
        <AuthProvider>
          <CartProvider>
            <Routes>
              <Route path="/cart" element={<CartPage />} />
            </Routes>
          </CartProvider>
        </AuthProvider>
      </MemoryRouter>,
    );

    await screen.findByTestId('cart-empty');
    expect(screen.queryByTestId('cart-row-aurora-mug')).not.toBeInTheDocument();
  });
});
