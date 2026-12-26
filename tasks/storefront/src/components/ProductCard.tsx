import { Link } from 'react-router-dom';
import type { Product } from '../api/types';
import { CompareToggleButton } from '../features/compare/CompareToggleButton';
import { WishlistButton } from '../features/wishlist/WishlistButton';
import { formatCents } from '../lib/format';

export function ProductCard({ product }: { product: Product }) {
  const availability = product.stock > 0 ? `${product.stock} in stock` : 'Out of stock';
  return (
    <article className="product-card" data-testid="product-card" data-product-id={product.id}>
      <Link to={`/product/${product.id}`} className="product-card-link">
        <div
          className="product-swatch"
          style={{ background: `linear-gradient(145deg, ${product.accent}, #222831)` }}
          aria-hidden="true"
        >
          <span>{product.name.charAt(0)}</span>
        </div>
        <div className="product-card-body">
          <p className="eyebrow">{product.category ?? 'Uncategorised'}</p>
          <h2>{product.name}</h2>
          <p className="product-price">{formatCents(product.priceCents)}</p>
          <p className="muted">
            <span aria-hidden="true">★</span> {product.rating.toFixed(1)} · {availability}
          </p>
        </div>
      </Link>
      <div className="product-card-actions">
        <WishlistButton product={product} variant="card" />
        <CompareToggleButton product={product} variant="card" />
      </div>
    </article>
  );
}
