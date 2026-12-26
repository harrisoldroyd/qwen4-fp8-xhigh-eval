import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Header } from '../../src/components/Header';
import { cartItem, renderWithCart } from '../helpers';

describe('regression d6: header cart badge counts total quantity', () => {
  it('shows the total quantity, not quantity + 1', () => {
    renderWithCart(<Header />, {
      initialItems: [cartItem('aurora-mug', 1), cartItem('field-notebook', 2)],
    });
    expect(screen.getByTestId('cart-count')).toHaveTextContent('3');
    expect(screen.getByRole('link', { name: 'Cart, 3 items' })).toBeInTheDocument();
  });

  it('shows no badge for an empty cart', () => {
    renderWithCart(<Header />);
    expect(screen.queryByTestId('cart-count')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Cart, 0 items' })).toBeInTheDocument();
  });
});
