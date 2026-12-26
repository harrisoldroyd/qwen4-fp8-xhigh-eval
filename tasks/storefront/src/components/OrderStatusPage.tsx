import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { addressSummary, api } from '../api/client';
import type { Order } from '../api/types';
import { OrderTimeline } from '../features/addressBook/OrderTimeline';
import { formatCents, formatDate } from '../lib/format';
import { SHIPPING_LABELS } from '../lib/orderSummary';
import { useAuth } from '../state/AuthProvider';

const STATUS_STEPS: Order['status'][] = ['confirmed', 'packing', 'shipped', 'delivered'];

export function OrderStatusPage() {
  const { orderId = '' } = useParams();
  const [order, setOrder] = useState<Order | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'missing'>('loading');
  const { token } = useAuth();

  useEffect(() => {
    let active = true;
    setStatus('loading');
    api
      .getOrder(orderId, token ?? undefined)
      .then((next) => {
        if (!active) {
          return;
        }
        setOrder(next);
        setStatus('ready');
      })
      .catch(() => {
        if (active) {
          setStatus('missing');
        }
      });
    return () => {
      active = false;
    };
  }, [orderId, token]);

  const refreshOrder = useCallback(async () => {
    try {
      const next = await api.getOrder(orderId, token ?? undefined);
      setOrder(next);
      setStatus('ready');
    } catch {
      setStatus('missing');
    }
  }, [orderId, token]);

  const refreshRef = useRef(refreshOrder);
  useEffect(() => {
    refreshRef.current = refreshOrder;
  }, [refreshOrder]);

  useEffect(() => {
    function handleWindowFocus() {
      void refreshRef.current();
    }
    window.addEventListener('focus', handleWindowFocus);
    return () => {
      window.removeEventListener('focus', handleWindowFocus);
    };
  }, []);

  if (status === 'loading') {
    return <p className="status-panel">Loading your order…</p>;
  }

  if (status === 'missing' || !order) {
    return (
      <div className="status-panel">
        <h1>We could not find that order.</h1>
        <Link to="/orders" className="button">
          View all orders
        </Link>
      </div>
    );
  }

  const currentStep = STATUS_STEPS.indexOf(order.status);

  return (
    <section className="order-status">
      <div className="section-heading">
        <div>
          <p className="eyebrow">Order {order.id}</p>
          <h1>Thanks — your order is {order.status}.</h1>
          <p className="muted">Placed {formatDate(order.createdAt)}</p>
        </div>
        <button type="button" className="button" onClick={() => void refreshOrder()}>
          Refresh status
        </button>
      </div>

      <ol className="status-track">
        {STATUS_STEPS.map((step, index) => (
          <li key={step} className={index <= currentStep ? 'complete' : undefined}>
            <span className="status-dot" aria-hidden="true" />
            <span>{step.charAt(0).toUpperCase() + step.slice(1)}</span>
          </li>
        ))}
      </ol>

      <OrderTimeline order={order} />

      <div className="order-status-grid">
        <div className="order-panel">
          <h2>Items</h2>
          <ul className="checkout-items">
            {order.items.map((item) => (
              <li key={item.productId}>
                <span>
                  {item.quantity} × {item.name}
                </span>
                <span>{formatCents(item.priceCents * item.quantity)}</span>
              </li>
            ))}
          </ul>
          <dl className="totals">
            <div>
              <dt>Subtotal</dt>
              <dd>{formatCents(order.subtotalCents)}</dd>
            </div>
            {order.discountCents > 0 ? (
              <div>
                <dt>Discount</dt>
                <dd>−{formatCents(order.discountCents)}</dd>
              </div>
            ) : null}
            <div>
              <dt>{SHIPPING_LABELS[order.shippingMethod]}</dt>
              <dd>{formatCents(order.shippingCents)}</dd>
            </div>
            <div>
              <dt>Tax</dt>
              <dd>{formatCents(order.taxCents)}</dd>
            </div>
            <div className="total-row">
              <dt>Total</dt>
              <dd data-testid="order-total">{formatCents(order.totalCents)}</dd>
            </div>
          </dl>
        </div>

        <aside className="order-panel">
          <h2>Delivering to</h2>
          <p>
            <strong>{order.address.fullName}</strong>
            <br />
            {addressSummary(order.address)}
            <br />
            {order.address.country}
          </p>
          <p className="muted">{order.address.email}</p>
        </aside>
      </div>
    </section>
  );
}
