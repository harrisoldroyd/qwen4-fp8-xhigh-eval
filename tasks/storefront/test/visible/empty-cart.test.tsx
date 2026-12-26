import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { CartPage } from '../../src/components/CartPage';
import { renderWithCart } from '../helpers';

describe('empty cart', () => {
  it('shows the empty state and a way back to the shop', () => {
    renderWithCart(<CartPage />);

    expect(screen.getByRole('heading', { name: 'Your cart is empty.' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Browse the collection' })).toHaveAttribute(
      'href',
      '/',
    );
  });
});
