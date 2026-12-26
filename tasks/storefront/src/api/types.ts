export interface Product {
  id: string;
  name: string;
  description: string;
  priceCents: number;
  category: string | null;
  maxQuantity: number;
  stock: number;
  rating: number;
  accent: string;
  tags: string[];
}

export interface Review {
  id: string;
  productId: string;
  author: string;
  rating: number;
  body: string;
  website?: string;
  createdAt: string;
}

export interface CartItem {
  productId: string;
  name: string;
  priceCents: number;
  quantity: number;
  maxQuantity: number;
}

export interface Address {
  fullName: string;
  email: string;
  street: string;
  city: string;
  region: string;
  postcode: string;
  country: string;
}

export type ShippingMethod = 'standard' | 'express';

export interface Discount {
  code: string;
  percentOff: number;
  label: string;
}

export interface Order {
  id: string;
  userId?: string | null;
  items: CartItem[];
  address: Address;
  shippingMethod: ShippingMethod;
  subtotalCents: number;
  discountCents: number;
  shippingCents: number;
  taxCents: number;
  totalCents: number;
  status: 'confirmed' | 'packing' | 'shipped' | 'delivered';
  createdAt: string;
}

export interface User {
  id: string;
  name: string;
  email: string;
  cartId: string;
}

export interface Session {
  token: string;
  user: User;
}

export interface OrderDraft {
  userId?: string | null;
  items: CartItem[];
  address: Address;
  shippingMethod: ShippingMethod;
  subtotalCents: number;
  discountCents: number;
  shippingCents: number;
  taxCents: number;
  totalCents: number;
}
