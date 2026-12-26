import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  type ReactNode,
} from 'react';
import { api, type StorefrontApi } from '../api/client';
import type { CartItem, Product, User } from '../api/types';
import { mergeCartItems, toCartItem } from '../lib/cartMath';
import { syncMergedCart } from '../lib/cartSync';
import { discountCentsFor } from '../lib/pricing';
import { cartReducer, createCartState, type CartState } from './cartReducer';

export interface CartContextValue extends CartState {
  addItem: (product: Product, quantity?: number) => Promise<boolean>;
  updateQuantity: (productId: string, quantity: number) => Promise<void>;
  removeItem: (productId: string) => Promise<void>;
  applyDiscountCode: (code: string) => Promise<void>;
  loginAndMerge: (user: User) => Promise<void>;
  clearCart: () => void;
  clearError: () => void;
}

const CartContext = createContext<CartContextValue | null>(null);

interface CartProviderProps {
  children: ReactNode;
  initialItems?: CartItem[];
  cartId?: string;
  apiClient?: StorefrontApi;
}

function messageFor(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong. Please try again.';
}

export function CartProvider({
  children,
  initialItems = [],
  cartId = 'guest',
  apiClient = api,
}: CartProviderProps) {
  const [state, dispatch] = useReducer(cartReducer, initialItems, createCartState);
  const stateRef = useRef(state);
  const activeCartIdRef = useRef(cartId);
  // Serialises in-flight mutations per product so overlapping updates cannot
  // interleave optimistic dispatches and rollbacks against divergent state.
  const mutationQueueRef = useRef(new Map<string, Promise<unknown>>());

  function enqueueMutation<T>(key: string, task: () => Promise<T>): Promise<T> {
    const previous = mutationQueueRef.current.get(key) ?? Promise.resolve();
    const next = previous.then(task, task);
    mutationQueueRef.current.set(
      key,
      next.finally(() => {
        if (mutationQueueRef.current.get(key) === next) {
          mutationQueueRef.current.delete(key);
        }
      }),
    );
    return next;
  }

  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  useEffect(() => {
    activeCartIdRef.current = cartId;
  }, [cartId]);

  // Hydrate state from the server cart when the provider mounts with a
  // non-empty initialItems seed but an unseeded server cart. Without this,
  // every mutation is sent to an empty server cart and fails with
  // "That item is not in your cart." even though the items are visible.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const serverItems = await apiClient.getCart(cartId);
        if (cancelled) {
          return;
        }
        if (serverItems.length === 0 && initialItems.length > 0) {
          // Server cart is empty but we have a seed: push the seed up so the
          // server and client agree before any mutation runs.
          for (const item of initialItems) {
            await apiClient.addToCart(cartId, item.productId, item.quantity);
          }
        } else if (serverItems.length > 0) {
          // Server already has items: adopt them as the source of truth.
          dispatch({ type: 'REPLACE_ITEMS', items: serverItems });
        }
      } catch {
        // Hydration is best-effort; leave state as seeded if it fails.
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cartId, apiClient]);

  const addItem = useCallback(
    async (product: Product, quantity = 1): Promise<boolean> => {
      return enqueueMutation(`add:${product.id}`, async () => {
        const previousItems = stateRef.current.items;
        const item = toCartItem(product, quantity);
        dispatch({ type: 'ADD_ITEM', item });
        try {
          await apiClient.addToCart(activeCartIdRef.current, product.id, item.quantity);
          return true;
        } catch (error) {
          // Roll the optimistic add back so state matches the server, the same
          // way updateQuantity and removeItem do on failure.
          dispatch({ type: 'REPLACE_ITEMS', items: previousItems });
          dispatch({ type: 'SET_STATUS', status: 'error', error: messageFor(error) });
          return false;
        }
      });
    },
    [apiClient],
  );

  const updateQuantity = useCallback(
    async (productId: string, quantity: number) => {
      await enqueueMutation(`qty:${productId}`, async () => {
        const previousQuantity = stateRef.current.items.find(
          (item) => item.productId === productId,
        )?.quantity;
        dispatch({ type: 'SET_QUANTITY', productId, quantity });
        try {
          await apiClient.updateCartItem(activeCartIdRef.current, productId, quantity);
        } catch (error) {
          if (previousQuantity !== undefined) {
            dispatch({ type: 'SET_QUANTITY', productId, quantity: previousQuantity });
          }
          dispatch({ type: 'SET_STATUS', status: 'error', error: messageFor(error) });
        }
      });
    },
    [apiClient],
  );

  const removeItem = useCallback(
    async (productId: string) => {
      await enqueueMutation(`remove:${productId}`, async () => {
        const previousItems = stateRef.current.items;
        dispatch({ type: 'REMOVE_ITEM', productId });
        try {
          await apiClient.removeFromCart(activeCartIdRef.current, productId);
        } catch (error) {
          dispatch({ type: 'REPLACE_ITEMS', items: previousItems });
          dispatch({ type: 'SET_STATUS', status: 'error', error: messageFor(error) });
        }
      });
    },
    [apiClient],
  );

  const applyDiscountCode = useCallback(
    async (code: string) => {
      dispatch({ type: 'SET_STATUS', status: 'loading' });
      try {
        const discount = await apiClient.validateDiscount(code);
        const discountCents = discountCentsFor(stateRef.current.subtotalCents, discount.percentOff);
        dispatch({
          type: 'SET_DISCOUNT',
          discountCents,
          discountCode: discount.code,
        });
      } catch (error) {
        dispatch({ type: 'SET_STATUS', status: 'error', error: messageFor(error) });
      }
    },
    [apiClient],
  );

  const loginAndMerge = useCallback(
    async (user: User) => {
      dispatch({ type: 'SET_STATUS', status: 'syncing' });
      try {
        const guestItems = stateRef.current.items;
        const serverItems = await apiClient.getCart(user.cartId);
        const merged = mergeCartItems(guestItems, serverItems);
        activeCartIdRef.current = user.cartId;
        dispatch({
          type: 'REPLACE_ITEMS',
          items: merged,
        });
        await syncMergedCart(apiClient, user.cartId, serverItems, merged);
      } catch (error) {
        dispatch({ type: 'SET_STATUS', status: 'error', error: messageFor(error) });
      }
    },
    [apiClient],
  );

  const clearCart = useCallback(() => {
    dispatch({ type: 'CLEAR_CART' });
    // Also empty the server-side cart so purchased items do not resurrect on
    // the next hydration (e.g. after a reload or navigating back to the cart).
    void apiClient.clearCart(activeCartIdRef.current).catch(() => {
      // Best-effort: a failed server clear must not block the local clear.
    });
  }, [apiClient]);

  const clearError = useCallback(() => {
    dispatch({ type: 'SET_STATUS', status: 'idle', error: null });
  }, []);

  const value = useMemo<CartContextValue>(
    () => ({
      ...state,
      addItem,
      updateQuantity,
      removeItem,
      applyDiscountCode,
      loginAndMerge,
      clearCart,
      clearError,
    }),
    [state, addItem, updateQuantity, removeItem, applyDiscountCode, loginAndMerge, clearCart, clearError],
  );

  return <CartContext.Provider value={value}>{children}</CartContext.Provider>;
}

export function useCart(): CartContextValue {
  const context = useContext(CartContext);
  if (!context) {
    throw new Error('useCart must be used inside CartProvider');
  }
  return context;
}
