import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { api, type StorefrontApi } from '../../api/client';
import type { Product } from '../../api/types';
import { useAuth } from '../../state/AuthProvider';
import { useCart } from '../../state/CartProvider';
import { useToast } from '../facets/ToastCenter';
import { perfMetrics } from '../telemetry/perfMetrics';
import { useTelemetry } from '../telemetry/TelemetryProvider';
import {
  clearStoredWishlist,
  loadWishlist,
  mergeWishlists,
  saveWishlist,
  toWishlistItem,
  type WishlistItem,
} from './wishlistStorage';

export interface MoveAllResult {
  movedIds: string[];
  failedIds: string[];
  failedNames: string[];
}

export interface WishlistContextValue {
  items: WishlistItem[];
  isOpen: boolean;
  busy: boolean;
  lastError: string | null;
  openDrawer: () => void;
  closeDrawer: () => void;
  toggleDrawer: () => void;
  isSaved: (productId: string) => boolean;
  addToWishlist: (product: Product) => void;
  removeFromWishlist: (productId: string) => void;
  toggleItem: (product: Product) => void;
  clearWishlist: () => void;
  moveToCart: (productId: string) => Promise<boolean>;
  moveAllToCart: () => Promise<MoveAllResult>;
  clearError: () => void;
}

const NOOP_WISHLIST: WishlistContextValue = {
  items: [],
  isOpen: false,
  busy: false,
  lastError: null,
  openDrawer: () => {},
  closeDrawer: () => {},
  toggleDrawer: () => {},
  isSaved: () => false,
  addToWishlist: () => {},
  removeFromWishlist: () => {},
  toggleItem: () => {},
  clearWishlist: () => {},
  moveToCart: async () => false,
  moveAllToCart: async () => ({ movedIds: [], failedIds: [], failedNames: [] }),
  clearError: () => {},
};

const WishlistContext = createContext<WishlistContextValue>(NOOP_WISHLIST);

interface WishlistProviderProps {
  children: ReactNode;
  initialItems?: WishlistItem[];
  apiClient?: StorefrontApi;
}

export function WishlistProvider({
  children,
  initialItems,
  apiClient = api,
}: WishlistProviderProps) {
  const { user } = useAuth();
  const { addItem } = useCart();
  const { notify } = useToast();
  const { track } = useTelemetry();

  const scopeId = user?.id ?? null;
  const previousScopeRef = useRef<string | null>(scopeId);

  const [items, setItems] = useState<WishlistItem[]>(() => {
    if (initialItems) {
      return initialItems.map((entry) => ({ ...entry }));
    }
    return loadWishlist(scopeId);
  });
  const [isOpen, setIsOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [lastError, setLastError] = useState<string | null>(null);
  const itemsRef = useRef(items);

  useEffect(() => {
    itemsRef.current = items;
  }, [items]);

  useEffect(() => {
    const previousScope = previousScopeRef.current;
    if (previousScope === scopeId) {
      return;
    }
    previousScopeRef.current = scopeId;

    if (previousScope === null && scopeId !== null) {
      const accountItems = loadWishlist(scopeId);
      const merged = mergeWishlists(accountItems, itemsRef.current);
      setItems(merged);
      saveWishlist(scopeId, merged);
      clearStoredWishlist(null);
    } else if (previousScope !== null && scopeId === null) {
      setItems(loadWishlist(null));
    } else {
      setItems(loadWishlist(scopeId));
    }
  }, [scopeId]);

  const persist = useCallback(
    (next: WishlistItem[]) => {
      saveWishlist(scopeId, next);
    },
    [scopeId],
  );

  const openDrawer = useCallback(() => setIsOpen(true), []);
  const closeDrawer = useCallback(() => setIsOpen(false), []);
  const toggleDrawer = useCallback(() => setIsOpen((current) => !current), []);
  const clearError = useCallback(() => setLastError(null), []);

  const isSaved = useCallback(
    (productId: string) => items.some((entry) => entry.productId === productId),
    [items],
  );

  const addToWishlist = useCallback(
    (product: Product) => {
      setItems((current) => {
        if (current.some((entry) => entry.productId === product.id)) {
          return current;
        }
        const next = [toWishlistItem(product), ...current];
        persist(next);
        return next;
      });
      track('wishlist', 'item.saved', { productId: product.id });
    },
    [persist, track],
  );

  const removeFromWishlist = useCallback(
    (productId: string) => {
      setItems((current) => {
        const next = current.filter((entry) => entry.productId !== productId);
        persist(next);
        return next;
      });
      track('wishlist', 'item.removed', { productId });
    },
    [persist, track],
  );

  const toggleItem = useCallback(
    (product: Product) => {
      const exists = itemsRef.current.some((entry) => entry.productId === product.id);
      if (exists) {
        removeFromWishlist(product.id);
        notify({ title: `Removed ${product.name}`, detail: 'Removed from saved items.', tone: 'info' });
      } else {
        addToWishlist(product);
        notify({ title: `Saved ${product.name}`, detail: 'Added to your saved items.', tone: 'success' });
      }
    },
    [addToWishlist, removeFromWishlist, notify],
  );

  const clearWishlist = useCallback(() => {
    setItems([]);
    persist([]);
    setLastError(null);
    track('wishlist', 'list.cleared', {});
  }, [persist, track]);

  const moveToCart = useCallback(
    async (productId: string): Promise<boolean> => {
      const target = itemsRef.current.find((entry) => entry.productId === productId);
      if (!target) {
        return false;
      }
      setBusy(true);
      setLastError(null);
      try {
        const product = await perfMetrics.measureAsync('wishlist.move', () =>
          apiClient.getProduct(productId),
        );
        const added = await addItem(product, 1);
        if (!added) {
          setLastError(`Could not move ${target.name} to your cart.`);
          return false;
        }
        setItems((current) => {
          const next = current.filter((entry) => entry.productId !== productId);
          persist(next);
          return next;
        });
        track('wishlist', 'item.moved_to_cart', { productId });
        notify({ title: `Moved ${target.name} to cart`, tone: 'success' });
        return true;
      } catch (caught) {
        setLastError(
          caught instanceof Error
            ? caught.message
            : `Could not move ${target.name} to your cart.`,
        );
        return false;
      } finally {
        setBusy(false);
      }
    },
    [apiClient, addItem, persist, track, notify],
  );

  const moveAllToCart = useCallback(async (): Promise<MoveAllResult> => {
    const snapshot = [...itemsRef.current];
    if (snapshot.length === 0) {
      return { movedIds: [], failedIds: [], failedNames: [] };
    }
    setBusy(true);
    setLastError(null);
    try {
      const settled = await Promise.allSettled(
        snapshot.map(async (entry) => {
          const product = await apiClient.getProduct(entry.productId);
          const added = await addItem(product, 1);
          if (!added) {
            // addItem resolves false on server failure instead of rejecting;
            // surface that so the entry is counted as failed, not moved.
            throw new Error(`Could not move ${entry.name} to your cart.`);
          }
          return entry.productId;
        }),
      );

      const movedIds: string[] = [];
      const failedIds: string[] = [];
      const failedNames: string[] = [];

      settled.forEach((outcome, index) => {
        const entry = snapshot[index];
        if (outcome.status === 'fulfilled') {
          movedIds.push(outcome.value);
        } else {
          failedIds.push(entry.productId);
          failedNames.push(entry.name);
        }
      });

      if (movedIds.length > 0) {
        const movedSet = new Set(movedIds);
        setItems((current) => {
          const next = current.filter((entry) => !movedSet.has(entry.productId));
          persist(next);
          return next;
        });
      }

      if (failedNames.length > 0) {
        setLastError(`Could not move to cart: ${failedNames.join(', ')}.`);
      } else if (movedIds.length > 0) {
        notify({
          title: `Moved ${movedIds.length} ${movedIds.length === 1 ? 'item' : 'items'} to cart`,
          tone: 'success',
        });
      }

      track('wishlist', 'list.move_all', {
        movedCount: movedIds.length,
        failedCount: failedIds.length,
      });

      return { movedIds, failedIds, failedNames };
    } finally {
      setBusy(false);
    }
  }, [apiClient, addItem, persist, notify, track]);

  const value = useMemo<WishlistContextValue>(
    () => ({
      items,
      isOpen,
      busy,
      lastError,
      openDrawer,
      closeDrawer,
      toggleDrawer,
      isSaved,
      addToWishlist,
      removeFromWishlist,
      toggleItem,
      clearWishlist,
      moveToCart,
      moveAllToCart,
      clearError,
    }),
    [
      items,
      isOpen,
      busy,
      lastError,
      openDrawer,
      closeDrawer,
      toggleDrawer,
      isSaved,
      addToWishlist,
      removeFromWishlist,
      toggleItem,
      clearWishlist,
      moveToCart,
      moveAllToCart,
      clearError,
    ],
  );

  return <WishlistContext.Provider value={value}>{children}</WishlistContext.Provider>;
}

export function useWishlist(): WishlistContextValue {
  return useContext(WishlistContext);
}
