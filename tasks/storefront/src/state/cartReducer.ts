import type { CartItem } from '../api/types';
import { subtotalCents } from '../lib/cartMath';
import { cartTotalCents } from '../lib/pricing';
import { clampQuantity } from '../lib/quantity';

export type CartStatus = 'idle' | 'loading' | 'syncing' | 'error';

export interface CartState {
  items: CartItem[];
  subtotalCents: number;
  discountCents: number;
  discountCode: string | null;
  totalCents: number;
  status: CartStatus;
  error: string | null;
}

export type CartAction =
  | { type: 'SET_DISCOUNT'; discountCents: number; discountCode: string }
  | { type: 'ADD_ITEM'; item: CartItem }
  | { type: 'REMOVE_ITEM'; productId: string }
  | { type: 'SET_QUANTITY'; productId: string; quantity: number }
  | { type: 'REPLACE_ITEMS'; items: CartItem[] }
  | { type: 'CLEAR_CART' }
  | { type: 'SET_STATUS'; status: CartStatus; error?: string | null };

export function createCartState(items: CartItem[] = []): CartState {
  const subtotal = subtotalCents(items);
  return {
    items,
    subtotalCents: subtotal,
    discountCents: 0,
    discountCode: null,
    totalCents: subtotal,
    status: 'idle',
    error: null,
  };
}

export function cartReducer(state: CartState, action: CartAction): CartState {
  switch (action.type) {
    case 'ADD_ITEM': {
      const existing = state.items.find((item) => item.productId === action.item.productId);
      const items = existing
        ? state.items.map((item) =>
            item.productId === action.item.productId
              ? {
                  ...item,
                  quantity: clampQuantity(item.quantity + action.item.quantity, item.maxQuantity),
                }
              : item,
          )
        : [...state.items, { ...action.item }];
      const subtotal = subtotalCents(items);
      return {
        ...state,
        items,
        subtotalCents: subtotal,
        totalCents: cartTotalCents(subtotal, state.discountCents),
        status: 'idle',
        error: null,
      };
    }
    case 'REMOVE_ITEM': {
      const items = state.items.filter((item) => item.productId !== action.productId);
      const nextSubtotal = subtotalCents(items);
      return {
        ...state,
        items,
        subtotalCents: nextSubtotal,
        totalCents: cartTotalCents(nextSubtotal, state.discountCents),
        status: 'idle',
        error: null,
      };
    }
    case 'SET_QUANTITY': {
      const previous = state.items.find((item) => item.productId === action.productId);
      if (!previous) {
        return state;
      }
      const items = state.items.map((item) =>
        item.productId === action.productId
          ? { ...item, quantity: clampQuantity(action.quantity, item.maxQuantity) }
          : item,
      );
      const updated = items.find((item) => item.productId === action.productId);
      const delta = ((updated?.quantity ?? previous.quantity) - previous.quantity) * previous.priceCents;
      const subtotal = state.subtotalCents + delta;
      return {
        ...state,
        items,
        subtotalCents: subtotal,
        totalCents: cartTotalCents(subtotal, state.discountCents),
        status: 'idle',
        error: null,
      };
    }
    case 'REPLACE_ITEMS': {
      const subtotal = subtotalCents(action.items);
      return {
        ...state,
        items: action.items,
        subtotalCents: subtotal,
        totalCents: cartTotalCents(subtotal, state.discountCents),
        status: 'idle',
        error: null,
      };
    }
    case 'SET_DISCOUNT': {
      return {
        ...state,
        discountCents: action.discountCents,
        discountCode: action.discountCode,
        totalCents: cartTotalCents(state.subtotalCents, action.discountCents),
        status: 'idle',
        error: null,
      };
    }
    case 'CLEAR_CART': {
      return createCartState();
    }
    case 'SET_STATUS': {
      return {
        ...state,
        status: action.status,
        error: action.error ?? (action.status === 'error' ? state.error : null),
      };
    }
    default:
      return state;
  }
}
