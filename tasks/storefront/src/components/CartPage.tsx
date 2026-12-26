import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { ShippingEstimatorWidget } from '../features/addressBook/ShippingEstimatorWidget';
import { formatCents } from '../lib/format';
import { useCart } from '../state/CartProvider';
import { CartRow } from './CartRow';

export function CartPage() {
  const {
    items,
    subtotalCents,
    discountCents,
    discountCode,
    totalCents,
    status,
    error,
    updateQuantity,
    removeItem,
    applyDiscountCode,
    clearError,
  } = useCart();
  const [code, setCode] = useState('');
  const [applying, setApplying] = useState(false);
  const emptyRef = useRef<HTMLDivElement>(null);
  const wasEmptyRef = useRef(items.length === 0);

  // Keep keyboard focus inside the empty-cart region when the cart becomes
  // empty (e.g. after removing the last row), per the storefront spec.
  useEffect(() => {
    const isEmpty = items.length === 0;
    if (isEmpty && !wasEmptyRef.current) {
      emptyRef.current?.focus();
    }
    wasEmptyRef.current = isEmpty;
  }, [items.length]);

  async function handleDiscount(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setApplying(true);
    try {
      await applyDiscountCode(code);
    } finally {
      setApplying(false);
    }
  }

  if (items.length === 0) {
    return (
      <div
        className="status-panel cart-empty"
        data-testid="cart-empty"
        ref={emptyRef}
        tabIndex={-1}
      >
        <h1>Your cart is empty.</h1>
        <p className="muted">Pieces you add will show up here.</p>
        <Link to="/" className="button">
          Browse the collection
        </Link>
      </div>
    );
  }

  return (
    <section className="cart-page">
      <div className="section-heading">
        <div>
          <p className="eyebrow">Your order</p>
          <h1>Cart</h1>
        </div>
        <Link to="/" className="link-button">
          Continue shopping
        </Link>
      </div>

      {status === 'syncing' ? <p className="status-panel">Syncing your saved cart…</p> : null}
      {error ? (
        <div className="status-panel error" role="alert">
          <p>{error}</p>
          <button type="button" className="link-button" onClick={clearError}>
            Dismiss
          </button>
        </div>
      ) : null}

      <div className="cart-layout">
        <div className="cart-table-wrap">
          <table className="cart-table">
            <thead>
              <tr>
                <th scope="col">Item</th>
                <th scope="col">Quantity</th>
                <th scope="col" className="numeric">
                  Line total
                </th>
                <th scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {items.map((item, index) => (
                <CartRow
                  key={index}
                  item={item}
                  onQuantityChange={updateQuantity}
                  onRemove={removeItem}
                />
              ))}
            </tbody>
          </table>
        </div>

        <aside className="order-panel">
          <h2>Order summary</h2>
          <dl className="totals">
            <div>
              <dt>Subtotal</dt>
              <dd data-testid="cart-subtotal">{formatCents(subtotalCents)}</dd>
            </div>
            {discountCents > 0 ? (
              <div>
                <dt>Discount {discountCode ? `(${discountCode})` : ''}</dt>
                <dd data-testid="cart-discount">−{formatCents(discountCents)}</dd>
              </div>
            ) : null}
            <div>
              <dt>Shipping</dt>
              <dd className="muted">Calculated at checkout</dd>
            </div>
            <div className="total-row">
              <dt>Total</dt>
              <dd data-testid="cart-total">{formatCents(totalCents)}</dd>
            </div>
          </dl>

          <form className="discount-form" onSubmit={handleDiscount}>
            <label className="field">
              <span>Discount code</span>
              <input
                value={code}
                onChange={(event) => setCode(event.target.value)}
                placeholder="SAVE10"
                autoComplete="off"
              />
            </label>
            <button
              type="submit"
              className="button"
              disabled={applying || code.trim().length === 0}
            >
              {applying ? 'Checking…' : 'Apply'}
            </button>
          </form>

          <Link to="/checkout" className="button primary checkout-button">
            Go to checkout
          </Link>
          <p className="muted small">
            Taxes and shipping are calculated on the next step before you place the order.
          </p>

          <ShippingEstimatorWidget items={items} />
        </aside>
      </div>
    </section>
  );
}
