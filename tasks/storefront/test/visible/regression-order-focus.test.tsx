import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { beforeEach, describe, expect, it } from 'vitest';
import { __setMockLatency, api } from '../../src/api/client';
import { OrderStatusPage } from '../../src/components/OrderStatusPage';
import { cartItem } from '../helpers';
import { AuthProvider } from '../../src/state/AuthProvider';

describe('regression d10: window-focus refresh reloads the current order', () => {
  beforeEach(() => {
    __setMockLatency(0);
  });

  it('does not refetch a stale orderId after navigating between orders', async () => {
    const order1 = await api.createOrder({
      userId: 'usr-ada',
      items: [cartItem('aurora-mug')],
      address: {
        fullName: 'Ada',
        email: 'ada@example.com',
        street: '12 Rose Lane',
        city: 'Bristol',
        region: '',
        postcode: 'BS1 4TH',
        country: 'GB',
      },
      shippingMethod: 'standard',
      subtotalCents: 1800,
      discountCents: 0,
      shippingCents: 599,
      taxCents: 192,
      totalCents: 2591,
    });
    const order2 = await api.createOrder({
      userId: 'usr-grace',
      items: [cartItem('brass-ruler')],
      address: {
        fullName: 'Grace',
        email: 'grace@example.com',
        street: '88 Crosby Street',
        city: 'New York',
        region: 'NY',
        postcode: '10012',
        country: 'US',
      },
      shippingMethod: 'express',
      subtotalCents: 1600,
      discountCents: 0,
      shippingCents: 1499,
      taxCents: 128,
      totalCents: 3227,
    });

    // Sign in as the owner of both orders so the ownership check allows the
    // fetches (the stale-closure bug is about which order is refetched, not
    // about authorization).
    await api.login('ada@example.com', 'password123');

    function NavButton() {
      const navigate = useNavigate();
      return (
        <button
          type="button"
          onClick={() => {
            // Switch the active server session to order2's owner before
            // navigating, mirroring a real account switch.
            void api.login('grace@example.com', 'password123').then(() => {
              navigate(`/order/${order2.id}`);
            });
          }}
        >
          nav
        </button>
      );
    }

    render(
      <MemoryRouter initialEntries={[`/order/${order1.id}`]}>
        <AuthProvider>
          <NavButton />
          <Routes>
            <Route path="/order/:orderId" element={<OrderStatusPage />} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    );

    await screen.findByRole('heading', { name: /Thanks/ });
    expect(document.querySelector('.order-status .eyebrow')?.textContent).toContain(order1.id);

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'nav' }));
    await waitFor(() =>
      expect(document.querySelector('.order-status .eyebrow')?.textContent).toContain(order2.id),
    );


    window.dispatchEvent(new Event('focus'));
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(document.querySelector('.order-status .eyebrow')?.textContent).toContain(order2.id);
  });
});
