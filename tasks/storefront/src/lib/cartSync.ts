import type { StorefrontApi } from '../api/client';
import type { CartItem } from '../api/types';

export async function syncMergedCart(
  apiClient: StorefrontApi,
  cartId: string,
  serverItems: CartItem[],
  mergedItems: CartItem[],
): Promise<void> {
  const serverById = new Map(serverItems.map((item) => [item.productId, item]));
  for (const item of mergedItems) {
    const existing = serverById.get(item.productId);
    if (existing && existing.quantity === item.quantity) {
      continue;
    }
    if (!existing) {
      // New to the server cart: add the full merged quantity.
      await apiClient.addToCart(cartId, item.productId, item.quantity);
      continue;
    }
    if (item.quantity < existing.quantity) {
      // Server has more than the merged target: reset via update, then the
      // quantities match. addToCart would only increment, so it cannot reduce.
      await apiClient.updateCartItem(cartId, item.productId, item.quantity);
      continue;
    }
    // Server already has some of this item: add only the delta so the final
    // quantity equals the merged quantity instead of double-counting.
    await apiClient.addToCart(cartId, item.productId, item.quantity - existing.quantity);
  }
}
