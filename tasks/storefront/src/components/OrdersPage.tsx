import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api/client';
import type { Order } from '../api/types';
import { formatCents, formatDate } from '../lib/format';
import { useAuth } from '../state/AuthProvider';

export function OrdersPage() {
  const [orders, setOrders] = useState<Order[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const { token } = useAuth();

  useEffect(() => {
    let active = true;
    setError(null);
    api
      .listOrders(token ?? undefined)
      .then((next) => {
        if (active) {
          setOrders(next);
          setLoading(false);
        }
      })
      .catch((caught: unknown) => {
        if (active) {
          setError(caught instanceof Error ? caught.message : 'Could not load your orders.');
          setLoading(false);
        }
      });
    return () => {
      active = false;
    };
  }, [token]);

  return (
    <section>
      <div className="section-heading">
        <div>
          <p className="eyebrow">Account</p>
          <h1>Your orders</h1>
        </div>
      </div>
      {loading ? <p className="status-panel">Loading orders…</p> : null}
      {error ? (
        <div className="status-panel error" role="alert">
          <p>{error}</p>
        </div>
      ) : null}
      {!loading && !error && orders.length === 0 ? (
        <div className="status-panel">
          <h2>No orders yet.</h2>
          <p className="muted">When you place an order it will appear here.</p>
          <Link to="/" className="button">
            Browse the collection
          </Link>
        </div>
      ) : null}
      <ul className="order-list">
        {orders.map((order) => (
          <li key={order.id}>
            <Link to={`/order/${order.id}`}>
              <span>
                <strong>{order.id}</strong>
                <small>{formatDate(order.createdAt)}</small>
              </span>
              <span className="status-pill">{order.status}</span>
              <span>{formatCents(order.totalCents)}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
