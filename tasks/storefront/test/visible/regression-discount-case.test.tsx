import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { __setMockLatency, api } from '../../src/api/client';
import { CartPage } from '../../src/components/CartPage';
import { renderWithCart } from '../helpers';

describe('regression d7: discount codes are matched case-insensitively', () => {
  beforeEach(() => {
    __setMockLatency(0);
  });

  it('accepts a lowercase code', async () => {
    const user = userEvent.setup();
    renderWithCart(<CartPage />, {
      initialItems: [
        {
          productId: 'aurora-mug',
          name: 'Aurora Enamel Mug',
          priceCents: 1800,
          quantity: 1,
          maxQuantity: 8,
        },
      ],
    });

    await user.type(screen.getByLabelText('Discount code'), 'save10');
    await user.click(screen.getByRole('button', { name: 'Apply' }));

    await waitFor(() =>
      expect(screen.getByTestId('cart-discount')).toHaveTextContent('−$1.80'),
    );
    expect(screen.getByTestId('cart-total')).toHaveTextContent('$16.20');
  });

  it('accepts a mixed-case code with surrounding whitespace', async () => {
    const user = userEvent.setup();
    renderWithCart(<CartPage />, {
      initialItems: [
        {
          productId: 'aurora-mug',
          name: 'Aurora Enamel Mug',
          priceCents: 1800,
          quantity: 1,
          maxQuantity: 8,
        },
      ],
    });

    await user.type(screen.getByLabelText('Discount code'), '  Welcome15  ');
    await user.click(screen.getByRole('button', { name: 'Apply' }));

    await waitFor(() =>
      expect(screen.getByTestId('cart-discount')).toHaveTextContent('−$2.70'),
    );
  });
});
