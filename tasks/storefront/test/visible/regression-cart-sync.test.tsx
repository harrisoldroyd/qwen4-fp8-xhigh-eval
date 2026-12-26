import { describe, expect, it } from 'vitest';
import { __setMockLatency, api } from '../../src/api/client';
import { syncMergedCart } from '../../src/lib/cartSync';
import { cartItem } from '../helpers';

describe('regression d5: syncMergedCart sets the merged quantity, not a doubled one', () => {
  it('adds only the delta for items already on the server', async () => {
    __setMockLatency(0);
    // Server cart already has 1 mug.
    await api.addToCart('cart-grace', 'aurora-mug', 1);
    const serverItems = await api.getCart('cart-grace');

    // Guest also has 1 mug; merged target is 2.
    const merged = [cartItem('aurora-mug', 2)];
    await syncMergedCart(api, 'cart-grace', serverItems, merged);

    const after = await api.getCart('cart-grace');
    expect(after).toHaveLength(1);
    expect(after[0].quantity).toBe(2);
  });

  it('adds the full quantity for items new to the server', async () => {
    __setMockLatency(0);
    const merged = [cartItem('brass-ruler', 3)];
    await syncMergedCart(api, 'cart-grace', [], merged);
    const after = await api.getCart('cart-grace');
    expect(after[0].quantity).toBe(3);
  });

  it('reduces the server quantity when the merged target is smaller', async () => {
    __setMockLatency(0);
    await api.addToCart('cart-grace', 'aurora-mug', 5);
    const serverItems = await api.getCart('cart-grace');
    const merged = [cartItem('aurora-mug', 2)];
    await syncMergedCart(api, 'cart-grace', serverItems, merged);
    const after = await api.getCart('cart-grace');
    expect(after[0].quantity).toBe(2);
  });
});
