import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it } from 'vitest';
import { __setMockLatency } from '../../src/api/client';
import { CheckoutPage } from '../../src/components/CheckoutPage';
import { OrderStatusPage } from '../../src/components/OrderStatusPage';
import { cartItem, renderWithCart } from '../helpers';

async function fillAddress(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText('Full name'), 'Ada Lovelace');
  await user.type(screen.getByLabelText('Email'), 'ada@example.com');
  await user.type(screen.getByLabelText('Street address'), '12 Rose Lane');
  await user.type(screen.getByLabelText('City'), 'Bristol');
  await user.type(screen.getByLabelText('Postcode'), 'BS1 4TH');
  await user.selectOptions(screen.getByLabelText('Country'), 'GB');
}

describe('checkout', () => {
  beforeEach(() => {
    __setMockLatency(0);
  });

  it('places an express order and shows the confirmation', async () => {
    const user = userEvent.setup();
    renderWithCart(
      <Routes>
        <Route path="/checkout" element={<CheckoutPage />} />
        <Route path="/order/:orderId" element={<OrderStatusPage />} />
      </Routes>,
      {
        route: '/checkout',
        initialItems: [cartItem('aurora-mug')],
      },
    );

    await fillAddress(user);
    await user.click(screen.getByRole('radio', { name: /Express delivery/ }));

    expect(screen.getByTestId('summary-shipping')).toHaveTextContent('$14.99');
    expect(screen.getByTestId('summary-total')).toHaveTextContent('$34.43');

    await user.click(screen.getByTestId('place-order'));

    expect(
      await screen.findByRole('heading', { name: /Thanks — your order is confirmed/ }),
    ).toBeInTheDocument();
    expect(screen.getByTestId('order-total')).toHaveTextContent('$34.43');
  });
});
