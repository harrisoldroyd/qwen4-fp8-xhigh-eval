import { useMemo, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { Address, ShippingMethod } from '../api/types';
import { AddressBook } from '../features/addressBook/AddressBook';
import { buildDispatchGuidance } from '../features/addressBook/deliveryChecklist';
import { resolveShippingQuote } from '../features/addressBook/shippingEstimator';
import { perfMetrics } from '../features/telemetry/perfMetrics';
import { useTelemetry } from '../features/telemetry/TelemetryProvider';
import { submitOrder } from '../lib/checkout';
import { createEmptyAddress } from '../lib/countries';
import { formatCents } from '../lib/format';
import { validateAddress, type AddressErrors } from '../lib/validation';
import { useAuth } from '../state/AuthProvider';
import { useCart } from '../state/CartProvider';
import { AddressForm } from './AddressForm';
import { OrderSummary } from './OrderSummary';
import { QuantityStepper } from './QuantityStepper';

export function CheckoutPage() {
  const {
    items,
    discountCents,
    discountCode,
    error: cartError,
    updateQuantity,
    applyDiscountCode,
    clearCart,
  } = useCart();
  const { user } = useAuth();
  const { track } = useTelemetry();
  const navigate = useNavigate();
  const [address, setAddress] = useState<Address>(createEmptyAddress);
  const [shippingMethod, setShippingMethod] = useState<ShippingMethod>('standard');
  const [promoCode, setPromoCode] = useState('');
  const [applyingPromo, setApplyingPromo] = useState(false);
  const [errors, setErrors] = useState<AddressErrors>({});
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const quote = resolveShippingQuote(items, discountCents, shippingMethod, address.country);
  const summary = quote.summary;
  const guidance = useMemo(
    () =>
      buildDispatchGuidance(items, address.country, shippingMethod, summary.subtotalCents),
    [items, address.country, shippingMethod, summary.subtotalCents],
  );

  async function handleApplyPromo() {
    if (!promoCode.trim()) {
      return;
    }
    setApplyingPromo(true);
    try {
      await applyDiscountCode(promoCode);
      track('promo', 'checkout.applied', { code: promoCode.trim().toUpperCase() });
    } finally {
      setApplyingPromo(false);
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) {
      return;
    }
    const nextErrors = validateAddress(address);
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) {
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const order = await perfMetrics.measureAsync('checkout.submit', () =>
        submitOrder({
          userId: user?.id ?? null,
          items,
          address,
          shippingMethod,
          subtotalCents: summary.subtotalCents,
          discountCents: summary.discountCents,
          shippingCents: summary.shippingCents,
          taxCents: summary.taxCents,
          totalCents: summary.totalCents,
        }),
      );
      track('checkout', 'order.placed', {
        orderId: order.id,
        totalCents: order.totalCents,
        shippingMethod,
      });
      clearCart();
      navigate(`/order/${order.id}`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not place the order.');
    } finally {
      setSubmitting(false);
    }
  }

  if (items.length === 0) {
    return (
      <div className="status-panel">
        <h1>There is nothing to check out.</h1>
        <Link to="/" className="button">
          Browse the collection
        </Link>
      </div>
    );
  }

  return (
    <section className="checkout-page">
      <div className="section-heading">
        <div>
          <p className="eyebrow">Secure checkout</p>
          <h1>Checkout</h1>
        </div>
        <Link to="/cart" className="link-button">
          Back to cart
        </Link>
      </div>

      {error || cartError ? (
        <div className="status-panel error" role="alert">
          <p>{error ?? cartError}</p>
        </div>
      ) : null}

      <form className="checkout-layout" onSubmit={handleSubmit} noValidate>
        <div className="checkout-main">
          <section>
            <h2>Delivery address</h2>
            <AddressBook
              userId={user?.id}
              currentAddress={address}
              onSelectAddress={(nextAddress) => {
                setAddress(nextAddress);
                setErrors({});
              }}
            />
            <AddressForm value={address} onChange={setAddress} errors={errors} />
          </section>

          <section>
            <h2>Delivery speed</h2>
            <fieldset className="shipping-options">
              <legend className="sr-only">Delivery speed</legend>
              <label
                className={
                  shippingMethod === 'standard' ? 'shipping-option selected' : 'shipping-option'
                }
              >
                <input
                  type="radio"
                  name="shippingMethod"
                  value="standard"
                  checked={shippingMethod === 'standard'}
                  onChange={() => setShippingMethod('standard')}
                />
                <span>
                  <strong>Standard delivery</strong>
                  <small>3–5 working days · $5.99</small>
                </span>
              </label>
              <label
                className={
                  shippingMethod === 'express' ? 'shipping-option selected' : 'shipping-option'
                }
              >
                <input
                  type="radio"
                  name="shippingMethod"
                  value="express"
                  checked={shippingMethod === 'express'}
                  onChange={() => setShippingMethod('express')}
                />
                <span>
                  <strong>Express delivery</strong>
                  <small>1–2 working days · $14.99</small>
                </span>
              </label>
            </fieldset>
            <div className="dispatch-guidance" data-testid="dispatch-guidance">
              <p className="small">
                <strong>{quote.zone.carrier}</strong> ({quote.zone.label}) · Est. arrival{' '}
                <span>{quote.etaLabel}</span>
              </p>
              <p className="muted small">{guidance.cutoffNote}</p>
              <p className="muted small">{guidance.customsNote}</p>
              <p className="muted small">{guidance.packagingNote}</p>
            </div>
          </section>

          <section>
            <h2>Review your items</h2>
            <ul className="checkout-items">
              {items.map((item) => (
                <li key={item.productId} className="checkout-item-row">
                  <div className="checkout-item-meta">
                    <span>
                      {item.quantity} × {item.name}
                    </span>
                    <QuantityStepper
                      value={item.quantity}
                      max={item.maxQuantity}
                      onChange={(nextQuantity) => void updateQuantity(item.productId, nextQuantity)}
                      label={`Checkout quantity for ${item.name}`}
                    />
                  </div>
                  <span>{formatCents(item.priceCents * item.quantity)}</span>
                </li>
              ))}
            </ul>
          </section>
        </div>

        <aside className="order-panel">
          <OrderSummary
            summary={summary}
            shippingMethod={shippingMethod}
            discountCode={discountCode}
          />
          <div className="discount-form">
            <label className="field">
              <span>Checkout discount code</span>
              <input
                aria-label="Checkout discount code"
                value={promoCode}
                onChange={(event) => setPromoCode(event.target.value)}
                placeholder="SAVE10"
                autoComplete="off"
              />
            </label>
            <button
              type="button"
              className="button"
              disabled={applyingPromo || promoCode.trim().length === 0}
              onClick={() => void handleApplyPromo()}
            >
              {applyingPromo ? 'Checking…' : 'Apply code'}
            </button>
          </div>
          <button
            type="submit"
            className="button primary checkout-button"
            data-testid="place-order"
            disabled={submitting}
          >
            {submitting ? 'Placing order…' : 'Place order'}
          </button>
          <p className="muted small">
            By placing this order you agree to our returns policy. No payment is taken in this
            demo storefront.
          </p>
        </aside>
      </form>
    </section>
  );
}
