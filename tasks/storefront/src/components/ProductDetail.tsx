import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api } from '../api/client';
import type { Product } from '../api/types';
import { CompareToggleButton } from '../features/compare/CompareToggleButton';
import { RecentlyViewedStrip } from '../features/facets/RecentlyViewedStrip';
import { perfMetrics } from '../features/telemetry/perfMetrics';
import { sessionTracker } from '../features/telemetry/sessionTracker';
import { WishlistButton } from '../features/wishlist/WishlistButton';
import { formatCents } from '../lib/format';
import { useCart } from '../state/CartProvider';
import { ProductReviews } from './ProductReviews';
import { QuantityStepper } from './QuantityStepper';

export function ProductDetail() {
  const { productId = '' } = useParams();
  const { addItem } = useCart();
  const [product, setProduct] = useState<Product | null>(null);
  const [quantity, setQuantity] = useState(1);
  const [status, setStatus] = useState<'loading' | 'ready' | 'missing'>('loading');
  const [notice, setNotice] = useState<string | null>(null);
  const [addError, setAddError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    let active = true;
    setNotice(null);
    setAddError(null);
    perfMetrics
      .measureAsync('product.fetch', () => api.getProduct(productId))
      .then((nextProduct) => {
        if (!active) {
          return;
        }
        setProduct(nextProduct);
        setQuantity(1);
        setStatus('ready');
        sessionTracker.recordProductView(nextProduct.id);
      })
      .catch(() => {
        if (active) {
          setProduct(null);
          setStatus('missing');
        }
      });
    return () => {
      active = false;
    };
  }, [productId]);

  if (status === 'loading') {
    return <p className="status-panel">Loading this piece…</p>;
  }

  if (status === 'missing' || !product) {
    return (
      <div className="status-panel">
        <h1>We could not find that piece.</h1>
        <Link to="/" className="button">
          Back to the shop
        </Link>
      </div>
    );
  }

  async function handleAdd() {
    if (!product) {
      return;
    }
    setAdding(true);
    setNotice(null);
    setAddError(null);
    const ok = await addItem(product, quantity);
    setAdding(false);
    if (ok) {
      setNotice(`Added ${quantity} × ${product.name} to your cart.`);
    } else {
      setAddError('Could not add this item to your cart. Please try again.');
    }
  }

  return (
    <>
      <article className="product-detail">
        <div
          className="product-detail-swatch"
          style={{ background: `linear-gradient(150deg, ${product.accent}, #20262c)` }}
          aria-hidden="true"
        >
          <span>{product.name.charAt(0)}</span>
        </div>
        <div className="product-detail-body">
          <p className="eyebrow">{product.category ?? 'Uncategorised'}</p>
          <h1>{product.name}</h1>
          <p className="product-price large">{formatCents(product.priceCents)}</p>
          <p className="muted">
            <span aria-hidden="true">★</span> {product.rating.toFixed(1)} · {product.stock} in stock
          </p>
          <p className="lede">{product.description}</p>
          <div className="tag-row">
            {product.tags.map((tag) => (
              <span className="tag" key={tag}>
                {tag}
              </span>
            ))}
          </div>

          <div className="purchase-row">
            <QuantityStepper
              value={quantity}
              max={product.maxQuantity}
              onChange={setQuantity}
              label={`Quantity for ${product.name}`}
            />
            <button
              type="button"
              className="button primary"
              onClick={handleAdd}
              disabled={adding || product.stock <= 0}
            >
              {adding ? 'Adding…' : 'Add to cart'}
            </button>
            <WishlistButton product={product} variant="detail" />
            <CompareToggleButton product={product} variant="detail" />
          </div>
          <p className="muted">Maximum {product.maxQuantity} per order.</p>
          {notice ? (
            <p className="notice" role="status">
              {notice}{' '}
              <Link to="/cart">View cart</Link>
            </p>
          ) : null}
          {addError ? (
            <p className="form-error" role="alert">
              {addError}
            </p>
          ) : null}

          <ProductReviews productId={product.id} />
        </div>
      </article>
      <RecentlyViewedStrip excludeProductId={product.id} />
    </>
  );
}
