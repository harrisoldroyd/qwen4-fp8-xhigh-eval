import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import type { Product } from '../../api/types';
import { PRODUCTS } from '../../api/fixtures';
import { useToast } from '../facets/ToastCenter';
import { useTelemetry } from '../telemetry/TelemetryProvider';

export const MAX_COMPARE_ITEMS = 4;
const COMPARE_STORAGE_KEY = 'northwind.compare.ids';

export interface CompareContextValue {
  items: Product[];
  modalOpen: boolean;
  isComparing: (productId: string) => boolean;
  toggleCompare: (product: Product) => void;
  removeFromCompare: (productId: string) => void;
  clearCompare: () => void;
  openModal: () => void;
  closeModal: () => void;
}

const NOOP_COMPARE: CompareContextValue = {
  items: [],
  modalOpen: false,
  isComparing: () => false,
  toggleCompare: () => {},
  removeFromCompare: () => {},
  clearCompare: () => {},
  openModal: () => {},
  closeModal: () => {},
};

const CompareContext = createContext<CompareContextValue>(NOOP_COMPARE);

function readStoredCompareProducts(): Product[] {
  try {
    const raw = window.sessionStorage.getItem(COMPARE_STORAGE_KEY);
    if (!raw) {
      return [];
    }
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    const found: Product[] = [];
    for (const id of parsed) {
      if (typeof id !== 'string') {
        continue;
      }
      const match = PRODUCTS.find((product) => product.id === id);
      if (match && !found.some((existing) => existing.id === match.id)) {
        found.push({ ...match, tags: [...match.tags] });
      }
    }
    return found.slice(0, MAX_COMPARE_ITEMS);
  } catch {
    return [];
  }
}

function saveCompareProducts(items: Product[]): void {
  try {
    window.sessionStorage.setItem(
      COMPARE_STORAGE_KEY,
      JSON.stringify(items.map((item) => item.id)),
    );
  } catch {
    // Ignore storage failures.
  }
}

export function CompareProvider({
  children,
  initialItems,
}: {
  children: ReactNode;
  initialItems?: Product[];
}) {
  const [items, setItems] = useState<Product[]>(() =>
    initialItems ? initialItems.slice(0, MAX_COMPARE_ITEMS) : readStoredCompareProducts(),
  );
  const [modalOpen, setModalOpen] = useState(false);
  const { notify } = useToast();
  const { track } = useTelemetry();

  const isComparing = useCallback(
    (productId: string) => items.some((item) => item.id === productId),
    [items],
  );

  const toggleCompare = useCallback(
    (product: Product) => {
      setItems((current) => {
        const exists = current.some((item) => item.id === product.id);
        if (exists) {
          const next = current.filter((item) => item.id !== product.id);
          saveCompareProducts(next);
          track('compare', 'item.removed', { productId: product.id });
          if (next.length < 2) {
            setModalOpen(false);
          }
          return next;
        }
        if (current.length >= MAX_COMPARE_ITEMS) {
          notify({
            title: `Compare list is full (${MAX_COMPARE_ITEMS} max)`,
            detail: 'Remove an item before adding another to compare.',
            tone: 'warning',
          });
          return current;
        }
        const next = [...current, { ...product, tags: [...product.tags] }];
        saveCompareProducts(next);
        track('compare', 'item.added', { productId: product.id, count: next.length });
        return next;
      });
    },
    [notify, track],
  );

  const removeFromCompare = useCallback(
    (productId: string) => {
      setItems((current) => {
        const next = current.filter((item) => item.id !== productId);
        saveCompareProducts(next);
        if (next.length < 2) {
          setModalOpen(false);
        }
        return next;
      });
      track('compare', 'item.removed', { productId });
    },
    [track],
  );

  const clearCompare = useCallback(() => {
    setItems([]);
    saveCompareProducts([]);
    setModalOpen(false);
    track('compare', 'list.cleared', {});
  }, [track]);

  const openModal = useCallback(() => {
    setModalOpen(true);
    track('compare', 'modal.opened', {});
  }, [track]);

  const closeModal = useCallback(() => {
    setModalOpen(false);
  }, []);

  const value = useMemo<CompareContextValue>(
    () => ({
      items,
      modalOpen,
      isComparing,
      toggleCompare,
      removeFromCompare,
      clearCompare,
      openModal,
      closeModal,
    }),
    [
      items,
      modalOpen,
      isComparing,
      toggleCompare,
      removeFromCompare,
      clearCompare,
      openModal,
      closeModal,
    ],
  );

  return <CompareContext.Provider value={value}>{children}</CompareContext.Provider>;
}

export function useCompare(): CompareContextValue {
  return useContext(CompareContext);
}
