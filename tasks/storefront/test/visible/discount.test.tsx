import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { __setMockLatency } from '../../src/api/client';
import { CartPage } from '../../src/components/CartPage';
import { cartItem, renderWithCart } from '../helpers';

describe('discount', () => {
  beforeEach(() => {
    __setMockLatency(0);
  });

  it('applies a valid code and updates the total', async () => {
    const user = userEvent.setup();
    renderWithCart(<CartPage />, { initialItems: [cartItem('aurora-mug')] });

    await user.type(screen.getByLabelText('Discount code'), 'SAVE10');
    await user.click(screen.getByRole('button', { name: 'Apply' }));

    await waitFor(() =>
      expect(screen.getByTestId('cart-discount')).toHaveTextContent('−$1.80'),
    );
    expect(screen.getByTestId('cart-total')).toHaveTextContent('$16.20');
  });
});
