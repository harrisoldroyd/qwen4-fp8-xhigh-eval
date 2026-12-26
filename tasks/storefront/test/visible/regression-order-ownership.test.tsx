import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it } from 'vitest';
import { __setMockLatency, api } from '../../src/api/client';
import { OrderStatusPage } from '../../src/components/OrderStatusPage';
import { cartItem } from '../helpers';
import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AuthProvider } from '../../src/state/AuthProvider';

async function seedOrder(userId: string, cartId: string) {
  await api.addToCart(cartId, 'aurora-mug', 1);
  const items = await api.getCart(cartId);
  return api.createOrder({
    userId,
    items,
    address: {
      fullName: 'Owner',
      email: 'owner@example.com',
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
}

describe('regression d3: orders are scoped to the signed-in user', () => {
  beforeEach(() => {
    __setMockLatency(0);
  });

  it('getOrder rejects another user order even with a valid session', async () => {
    const adaOrder = await seedOrder('usr-ada', 'cart-ada');
    const session = await api.login('ada@example.com', 'password123');

    // Ada's own order is readable with her token.
    const own = await api.getOrder(adaOrder.id, session.token);
    expect(own.id).toBe(adaOrder.id);

    // Grace's order is not readable by Ada.
    const graceOrder = await seedOrder('usr-grace', 'cart-grace');
    await expect(api.getOrder(graceOrder.id, session.token)).rejects.toThrow(
      'Order not found.',
    );
  });

  it('listOrders returns only the signed-in user orders', async () => {
    await seedOrder('usr-ada', 'cart-ada');
    await seedOrder('usr-grace', 'cart-grace');
    const session = await api.login('grace@example.com', 'password123');

    const orders = await api.listOrders(session.token);
    expect(orders.map((order) => order.userId)).toEqual(['usr-grace']);
    expect(orders.every((order) => order.userId === 'usr-grace')).toBe(true);
  });

  it('an unauthenticated viewer cannot read any order', async () => {
    const adaOrder = await seedOrder('usr-ada', 'cart-ada');
    await expect(api.getOrder(adaOrder.id)).rejects.toThrow('Order not found.');
    const orders = await api.listOrders();
    expect(orders).toEqual([]);
  });

  it('OrderStatusPage shows not-found for another user order', async () => {
    const adaOrder = await seedOrder('usr-ada', 'cart-ada');
    // Sign in as Grace, then try to view Ada's order.
    await api.login('grace@example.com', 'password123');

    render(
      <MemoryRouter initialEntries={[`/order/${adaOrder.id}`]}>
        <AuthProvider>
          <Routes>
            <Route path="/order/:orderId" element={<OrderStatusPage />} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    );

    await screen.findByRole('heading', { name: 'We could not find that order.' });
    expect(document.body.textContent).not.toContain('ada@example.com');
  });
});
