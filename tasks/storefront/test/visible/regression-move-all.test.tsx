import { waitFor } from '@testing-library/react';
import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it } from 'vitest';
import { __setMockLatency, api, ApiError } from '../../src/api/client';
import { CartProvider } from '../../src/state/CartProvider';
import { AuthProvider } from '../../src/state/AuthProvider';
import { ToastProvider } from '../../src/features/facets/ToastCenter';
import { WishlistProvider, useWishlist } from '../../src/features/wishlist/WishlistProvider';
import { productFixture } from '../helpers';

describe('regression d13: moveAllToCart reports failed moves as failed', () => {
  beforeEach(() => {
    __setMockLatency(0);
  });

  it('counts an item whose add is rejected in failedIds, not movedIds', async () => {
    const mug = productFixture('aurora-mug');
    const failingClient = {
      ...api,
      addToCart: async () => {
        throw new ApiError('stock', 409);
      },
    };

    let wishlist: ReturnType<typeof useWishlist> | undefined;
    function Probe() {
      wishlist = useWishlist();
      return null;
    }

    render(
      <MemoryRouter>
        <ToastProvider>
          <AuthProvider>
            <CartProvider apiClient={failingClient as never}>
              <WishlistProvider
                apiClient={failingClient as never}
                initialItems={[
                  {
                    productId: mug.id,
                    name: mug.name,
                    priceCents: mug.priceCents,
                    category: mug.category,
                    accent: mug.accent,
                    savedAt: '2026-01-01T00:00:00.000Z',
                  },
                ]}
              >
                <Probe />
              </WishlistProvider>
            </CartProvider>
          </AuthProvider>
        </ToastProvider>
      </MemoryRouter>,
    );

    await waitFor(() => expect(wishlist).toBeDefined());

    const result = await wishlist!.moveAllToCart();

    expect(result.movedIds).toEqual([]);
    expect(result.failedIds).toEqual([mug.id]);
    expect(result.failedNames).toEqual([mug.name]);
    // The item must remain in the wishlist when the move fails.
    expect(wishlist!.items).toHaveLength(1);
  });
});
