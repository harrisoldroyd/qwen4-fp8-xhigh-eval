import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it } from 'vitest';
import { __setMockLatency } from '../../src/api/client';
import { CartPage } from '../../src/components/CartPage';
import { renderWithCart, cartItem } from '../helpers';

describe('regression d9: emptying the cart keeps focus in the empty-cart region', () => {
  beforeEach(() => {
    __setMockLatency(0);
  });

  it('moves focus into the empty-cart region after removing the last item', async () => {
    const user = userEvent.setup();
    renderWithCart(<CartPage />, { initialItems: [cartItem('aurora-mug')] });

    const removeButton = screen.getByRole('button', {
      name: 'Remove Aurora Enamel Mug',
    });
    removeButton.focus();
    expect(document.activeElement).toBe(removeButton);

    await user.click(removeButton);

    await waitFor(() => expect(screen.getByTestId('cart-empty')).toBeInTheDocument());
    const emptyRegion = screen.getByTestId('cart-empty');
    expect(emptyRegion.contains(document.activeElement)).toBe(true);
  });
});
