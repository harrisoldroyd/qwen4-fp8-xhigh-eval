import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it } from 'vitest';
import { __setMockLatency, api } from '../../src/api/client';
import { ToastCenter, ToastProvider } from '../../src/features/facets/ToastCenter';
import { WishlistButton } from '../../src/features/wishlist/WishlistButton';
import { WishlistDrawer } from '../../src/features/wishlist/WishlistDrawer';
import { WishlistProvider, useWishlist } from '../../src/features/wishlist/WishlistProvider';
import { AuthProvider } from '../../src/state/AuthProvider';
import { CartProvider } from '../../src/state/CartProvider';
import { productFixture } from '../helpers';

function WishlistHarness() {
  const { openDrawer, items } = useWishlist();
  const mug = productFixture('aurora-mug');
  return (
    <div>
      <WishlistButton product={mug} variant="detail" />
      <button type="button" onClick={openDrawer}>
        Open wishlist ({items.length})
      </button>
      <WishlistDrawer />
    </div>
  );
}

describe('wishlist', () => {
  beforeEach(() => {
    __setMockLatency(0);
  });

  it('saves a product and moves it to the cart from the drawer', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <ToastProvider>
          <AuthProvider>
            <CartProvider>
              <WishlistProvider>
                <WishlistHarness />
                <ToastCenter />
              </WishlistProvider>
            </CartProvider>
          </AuthProvider>
        </ToastProvider>
      </MemoryRouter>,
    );

    await user.click(screen.getByRole('button', { name: 'Save Aurora Enamel Mug to wishlist' }));
    expect(screen.getByRole('button', { name: 'Open wishlist (1)' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Open wishlist (1)' }));
    expect(screen.getByTestId('wishlist-item-aurora-mug')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Move to cart' }));

    await waitFor(() =>
      expect(screen.queryByTestId('wishlist-item-aurora-mug')).not.toBeInTheDocument(),
    );

    const cart = await api.getCart('guest');
    expect(cart.map((item) => item.productId)).toEqual(['aurora-mug']);
  });

  it('imports valid product IDs from a wishlist share code', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <AuthProvider>
          <CartProvider>
            <WishlistProvider>
              <WishlistHarness />
            </WishlistProvider>
          </CartProvider>
        </AuthProvider>
      </MemoryRouter>,
    );

    await user.click(screen.getByRole('button', { name: 'Open wishlist (0)' }));
    await user.type(screen.getByLabelText('Import list code'), 'aurora-mug,brass-ruler');
    await user.click(screen.getByRole('button', { name: 'Import' }));

    expect(await screen.findByTestId('wishlist-item-aurora-mug')).toBeInTheDocument();
    expect(screen.getByTestId('wishlist-item-brass-ruler')).toBeInTheDocument();
  });
});
