import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { PRODUCTS } from '../../api/fixtures';
import { formatCents } from '../../lib/format';
import { useTelemetry } from '../telemetry/TelemetryProvider';

interface RecentlyViewedStripProps {
  excludeProductId?: string;
  limit?: number;
}

export function RecentlyViewedStrip({
  excludeProductId,
  limit = 4,
}: RecentlyViewedStripProps) {
  const { session } = useTelemetry();

  const recentProducts = useMemo(() => {
    const ids = session.recentProductIds.filter((id) => id !== excludeProductId).slice(0, limit);
    return ids
      .map((id) => PRODUCTS.find((product) => product.id === id))
      .filter((candidate): candidate is (typeof PRODUCTS)[number] => Boolean(candidate));
  }, [session.recentProductIds, excludeProductId, limit]);

  if (recentProducts.length === 0) {
    return null;
  }

  return (
    <section
      className="recently-viewed"
      aria-label="Recently viewed pieces"
      data-testid="recently-viewed"
    >
      <div className="section-heading">
        <div>
          <p className="eyebrow">Your session</p>
          <h2>Recently viewed</h2>
        </div>
      </div>
      <div className="recent-strip-grid">
        {recentProducts.map((product) => (
          <Link key={product.id} to={`/product/${product.id}`} className="recent-card">
            <span
              className="recent-swatch"
              style={{ background: `linear-gradient(145deg, ${product.accent}, #222831)` }}
              aria-hidden="true"
            >
              {product.name.charAt(0)}
            </span>
            <span className="recent-meta">
              <strong>{product.name}</strong>
              <small>{formatCents(product.priceCents)}</small>
            </span>
          </Link>
        ))}
      </div>
    </section>
  );
}
