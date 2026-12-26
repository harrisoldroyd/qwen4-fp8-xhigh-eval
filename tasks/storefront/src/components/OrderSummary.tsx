import type { ShippingMethod } from '../api/types';
import { formatCents } from '../lib/format';
import { SHIPPING_LABELS, type OrderSummary as Summary } from '../lib/orderSummary';

interface OrderSummaryProps {
  summary: Summary;
  shippingMethod: ShippingMethod;
  discountCode?: string | null;
}

export function OrderSummary({ summary, shippingMethod, discountCode }: OrderSummaryProps) {
  return (
    <div className="order-summary">
      <h2>Order summary</h2>
      <dl className="totals">
        <div>
          <dt>Subtotal</dt>
          <dd data-testid="summary-subtotal">{formatCents(summary.subtotalCents)}</dd>
        </div>
        {summary.discountCents > 0 ? (
          <div>
            <dt>Discount {discountCode ? `(${discountCode})` : ''}</dt>
            <dd data-testid="summary-discount">−{formatCents(summary.discountCents)}</dd>
          </div>
        ) : null}
        <div>
          <dt>{SHIPPING_LABELS[shippingMethod]}</dt>
          <dd data-testid="summary-shipping">{formatCents(summary.shippingCents)}</dd>
        </div>
        <div>
          <dt>Tax</dt>
          <dd data-testid="summary-tax">{formatCents(summary.taxCents)}</dd>
        </div>
        <div className="total-row">
          <dt>Total</dt>
          <dd data-testid="summary-total">{formatCents(summary.totalCents)}</dd>
        </div>
      </dl>
    </div>
  );
}
