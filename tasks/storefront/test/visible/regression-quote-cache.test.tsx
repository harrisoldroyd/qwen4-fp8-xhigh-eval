import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it } from 'vitest';
import { __setMockLatency } from '../../src/api/client';
import { CheckoutPage } from '../../src/components/CheckoutPage';
import { OrderStatusPage } from '../../src/components/OrderStatusPage';
import { renderWithCart, cartItem } from '../helpers';

describe('regression d2: quote cache reflects quantity and discount changes', () => {
  beforeEach(() => {
    __setMockLatency(0);
  });

  it('recomputes the summary after a quantity change and submits the correct total', async () => {
    const user = userEvent.setup();
    renderWithCart(
      <Routes>
        <Route path="/checkout" element={<CheckoutPage />} />
        <Route path="/order/:orderId" element={<OrderStatusPage />} />
      </Routes>,
      { route: '/checkout', initialItems: [cartItem('walnut-tray', 1)] },
    );

    // walnut-tray $56.00, standard shipping $5.99, tax 8% on $56.00 = $4.48
    expect(screen.getByTestId('summary-subtotal')).toHaveTextContent('$56.00');
    expect(screen.getByTestId('summary-total')).toHaveTextContent('$66.47');

    const stepper = screen.getByRole('group', {
      name: /Checkout quantity for Walnut Serving Tray/,
    });
    await user.click(within(stepper).getByRole('button', { name: /Increase/ }));

    // qty 2 -> subtotal $112.00, tax $8.96, shipping $5.99, total $126.95
    await waitFor(() =>
      expect(screen.getByTestId('summary-subtotal')).toHaveTextContent('$112.00'),
    );
    expect(screen.getByTestId('summary-total')).toHaveTextContent('$126.95');

    await user.type(screen.getByLabelText('Full name'), 'Ada Lovelace');
    await user.type(screen.getByLabelText('Email'), 'ada@example.com');
    await user.type(screen.getByLabelText('Street address'), '12 Rose Lane');
    await user.type(screen.getByLabelText('City'), 'Bristol');
    await user.type(screen.getByLabelText('Postcode'), 'BS1 4TH');
    await user.click(screen.getByTestId('place-order'));

    await screen.findByRole('heading', { name: /Thanks — your order is confirmed/ });
    // The confirmation must show the recomputed total, not the stale one.
    expect(screen.getByTestId('order-total')).toHaveTextContent('$126.95');
  });
});
