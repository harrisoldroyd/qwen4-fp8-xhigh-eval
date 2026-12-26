import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it } from 'vitest';
import { __setMockLatency } from '../../src/api/client';
import { ProductDetail } from '../../src/components/ProductDetail';
import { renderWithCart } from '../helpers';

describe('product detail', () => {
  beforeEach(() => {
    __setMockLatency(0);
  });

  it('adds the chosen product to the cart', async () => {
    const user = userEvent.setup();
    renderWithCart(
      <Routes>
        <Route path="/product/:productId" element={<ProductDetail />} />
      </Routes>,
      { route: '/product/aurora-mug' },
    );

    expect(
      await screen.findByRole('heading', { name: 'Aurora Enamel Mug' }),
    ).toBeInTheDocument();
    expect(screen.getByText('$18.00')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Add to cart' }));

    expect(
      await screen.findByText('Added 1 × Aurora Enamel Mug to your cart.', { exact: false }),
    ).toBeInTheDocument();
  });
});
