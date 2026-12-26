import { api, ApiError, type StorefrontApi } from '../api/client';
import type { Order, OrderDraft } from '../api/types';

function isRetryable(error: unknown): boolean {
  if (!(error instanceof ApiError)) {
    return false;
  }
  return error.status === 408 || error.status === 429 || error.status >= 500;
}

export async function submitOrder(
  draft: OrderDraft,
  client: StorefrontApi = api,
): Promise<Order> {
  try {
    return await client.createOrder(draft);
  } catch (error) {
    if (!isRetryable(error)) {
      throw error;
    }
    return client.createOrder(draft);
  }
}
