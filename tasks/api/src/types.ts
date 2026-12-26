export type Currency = "USD";

export interface User {
  id: string;
  name: string;
  email: string;
  createdAt: string;
}

export interface Category {
  id: string;
  name: string;
  slug: string;
}

export interface Product {
  id: string;
  name: string;
  slug: string;
  description: string;
  price: number;
  categoryId: string | null;
  stockOnHand: number;
  reserved: number;
  createdAt: string;
  updatedAt: string;
}

export interface CartItem {
  productId: string;
  quantity: number;
}

export interface Cart {
  id: string;
  userId: string;
  items: CartItem[];
  createdAt: string;
  updatedAt: string;
}

export type DiscountKind = "percentage" | "fixed";

export interface DiscountCode {
  code: string;
  kind: DiscountKind;
  value: number;
  minSubtotal: number;
  expiresAt: string | null;
  maxUses: number | null;
  uses: number;
  active: boolean;
  createdAt: string;
}

export type ReservationStatus = "held" | "committed" | "released";

export interface Reservation {
  id: string;
  groupId: string;
  userId: string;
  productId: string;
  quantity: number;
  status: ReservationStatus;
  expiresAt: string;
  createdAt: string;
}

export interface OrderItem {
  productId: string;
  name: string;
  unitPrice: number;
  quantity: number;
  lineTotal: number;
}

export type OrderStatus =
  | "pending"
  | "paid"
  | "partially_refunded"
  | "refunded"
  | "cancelled"
  | "fulfilled";

export interface Order {
  id: string;
  userId: string;
  items: OrderItem[];
  subtotal: number;
  discountCode: string | null;
  discountAmount: number;
  tax: number;
  total: number;
  status: OrderStatus;
  paymentId: string | null;
  reservationGroupId: string;
  refundedTotal: number;
  refundedQuantities?: Record<string, number>;
  createdAt: string;
  updatedAt: string;
}

export type PaymentStatus =
  | "authorized"
  | "captured"
  | "failed"
  | "partially_refunded"
  | "refunded";

export interface Payment {
  id: string;
  userId: string;
  orderId: string;
  amount: number;
  currency: Currency;
  status: PaymentStatus;
  providerReference: string;
  idempotencyKey: string;
  createdAt: string;
  updatedAt: string;
}

export type RefundStatus = "succeeded";

export interface RefundItemRequest {
  productId: string;
  quantity: number;
}

export interface Refund {
  id: string;
  orderId: string;
  paymentId: string;
  userId: string;
  amount: number;
  items?: RefundItemRequest[];
  status: RefundStatus;
  providerReference: string;
  createdAt: string;
}

export interface ProductListQuery {
  page?: number;
  limit?: number;
  category?: string;
  search?: string;
  sort?: "newest" | "price_asc" | "price_desc" | "name";
}

export interface ProductListResult {
  items: Product[];
  total: number;
  page: number;
  limit: number;
  pages: number;
}

export interface ProductInput {
  name: string;
  description: string;
  price: number;
  categoryId: string | null;
  stockOnHand: number;
}

export interface CreateOrderInput {
  id?: string;
  userId: string;
  items: OrderItem[];
  subtotal: number;
  discountCode: string | null;
  discountAmount: number;
  tax: number;
  total: number;
  paymentId: string;
  reservationGroupId: string;
}

export interface CheckoutInput {
  discountCode?: string | null;
  idempotencyKey?: string;
}

export interface CheckoutResult {
  order: Order;
  payment: Payment;
}

export interface AuthorizeInput {
  userId: string;
  orderId: string;
  amount: number;
  currency: Currency;
  idempotencyKey: string;
}

export interface AuthorizationResult {
  providerReference: string;
  authorizedAt: string;
}

export interface RefundInput {
  orderId: string;
  paymentId: string;
  amount: number;
  currency: Currency;
  idempotencyKey: string;
}

export interface RefundResult {
  providerReference: string;
  refundedAt: string;
}

export interface PaymentGateway {
  authorize(input: AuthorizeInput): Promise<AuthorizationResult>;
  refund(input: RefundInput): Promise<RefundResult>;
}

export interface CartView {
  id: string;
  userId: string;
  items: Array<CartItem & { product: Product; lineTotal: number }>;
  subtotal: number;
  updatedAt: string;
}

export interface DiscountView {
  code: string;
  kind: DiscountKind;
  value: number;
  minSubtotal: number;
  expiresAt: string | null;
  remainingUses: number | null;
}
