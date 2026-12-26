import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { CartPage } from '../../src/components/CartPage';
import { __setMockLatency } from '../../src/api/client';
import { cartItem, renderWithCart, seedGuestCart } from '../helpers';

describe('cart', () => {
  const items = [cartItem('aurora-mug'), cartItem('field-notebook')];

  beforeEach(async () => {
    __setMockLatency(0);
    await seedGuestCart(items);
  });

  it('updates a line total and removes a row', async () => {
    const user = userEvent.setup();
    renderWithCart(<CartPage />, { initialItems: items });

    expect(screen.getByTestId('cart-subtotal')).toHaveTextContent('$27.50');

    const mugRow = screen.getByTestId('cart-row-aurora-mug');
    await user.click(
      within(mugRow).getByRole('button', {
        name: 'Increase quantity for Aurora Enamel Mug',
      }),
    );

    await waitFor(() =>
      expect(screen.getByTestId('line-total-aurora-mug')).toHaveTextContent('$36.00'),
    );

    await user.click(
      within(mugRow).getByRole('button', { name: 'Remove Aurora Enamel Mug' }),
    );

    await waitFor(() =>
      expect(screen.queryByTestId('cart-row-aurora-mug')).not.toBeInTheDocument(),
    );
  });
});
