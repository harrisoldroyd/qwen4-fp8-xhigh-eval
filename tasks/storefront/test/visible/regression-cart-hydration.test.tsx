import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { __setMockLatency, api } from '../../src/api/client';
import { CartPage } from '../../src/components/CartPage';
import { renderWithCart, cartItem } from '../helpers';

describe('regression d12: cart mutations work against an unseeded server cart', () => {
  beforeEach(() => {
    __setMockLatency(0);
  });

  it('hydrates the server cart from initialItems and persists a quantity change', async () => {
    const user = userEvent.setup();
    renderWithCart(<CartPage />, {
      initialItems: [cartItem('aurora-mug'), cartItem('field-notebook')],
    });

    // Wait for hydration to push the seed to the server.
    await waitFor(async () => {
      const server = await api.getCart('guest');
      expect(server).toHaveLength(2);
    });

    const mugRow = screen.getByTestId('cart-row-aurora-mug');
    await user.click(
      within(mugRow).getByRole('button', {
        name: 'Increase quantity for Aurora Enamel Mug',
      }),
    );

    await waitFor(() =>
      expect(screen.getByTestId('line-total-aurora-mug')).toHaveTextContent('$36.00'),
    );

    // No error banner should appear.
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    const server = await api.getCart('guest');
    const mug = server.find((item) => item.productId === 'aurora-mug');
    expect(mug?.quantity).toBe(2);
  });
});
