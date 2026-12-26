import { useMemo } from 'react';
import type { Product } from '../../api/types';
import { formatCents } from '../../lib/format';
import {
  collectTopTags,
  computePriceDistribution,
  EMPTY_PRICE_RANGE,
  isPriceRangeActive,
  priceRangesEqual,
  type PriceRange,
} from './priceHistogram';

interface FacetSidebarProps {
  products: Product[];
  priceRange: PriceRange;
  minRating: number;
  selectedTag: string | null;
  onPriceRangeChange: (next: PriceRange) => void;
  onMinRatingChange: (next: number) => void;
  onTagChange: (next: string | null) => void;
  onClearFacets: () => void;
}

const RATING_CHOICES = [
  { value: 0, label: 'All ratings' },
  { value: 4.5, label: '4.5★ & up' },
  { value: 4.0, label: '4.0★ & up' },
];

export function FacetSidebar({
  products,
  priceRange,
  minRating,
  selectedTag,
  onPriceRangeChange,
  onMinRatingChange,
  onTagChange,
  onClearFacets,
}: FacetSidebarProps) {
  const distribution = useMemo(() => computePriceDistribution(products), [products]);
  const topTags = useMemo(() => collectTopTags(products, 8), [products]);
  const hasActiveFacets =
    isPriceRangeActive(priceRange) || minRating > 0 || selectedTag !== null;

  return (
    <aside className="facet-sidebar" aria-label="Refine catalogue" data-testid="facet-sidebar">
      <div className="facet-header">
        <h2>Refine</h2>
        {hasActiveFacets ? (
          <button type="button" className="link-button small" onClick={onClearFacets}>
            Clear facets
          </button>
        ) : null}
      </div>

      <section className="facet-section">
        <h3>Price range</h3>
        {products.length > 0 ? (
          <p className="muted small">
            {formatCents(distribution.minPriceCents)} – {formatCents(distribution.maxPriceCents)}{' '}
            (median {formatCents(distribution.medianPriceCents)})
          </p>
        ) : null}
        <ul className="histogram-list">
          {distribution.buckets.map((bucket) => {
            const selected = priceRangesEqual(priceRange, {
              minCents: bucket.minCents,
              maxCents: bucket.maxCents,
            });
            return (
              <li key={bucket.id}>
                <button
                  type="button"
                  className={selected ? 'histogram-btn active' : 'histogram-btn'}
                  aria-pressed={selected}
                  onClick={() =>
                    onPriceRangeChange(
                      selected
                        ? EMPTY_PRICE_RANGE
                        : { minCents: bucket.minCents, maxCents: bucket.maxCents },
                    )
                  }
                >
                  <span className="histogram-label">{bucket.label}</span>
                  <span className="histogram-bar-track" aria-hidden="true">
                    <span
                      className="histogram-bar-fill"
                      style={{ width: `${Math.round(bucket.ratio * 100)}%` }}
                    />
                  </span>
                  <span className="histogram-count">{bucket.count}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </section>

      <section className="facet-section">
        <h3>Customer rating</h3>
        <div className="rating-choices" role="group" aria-label="Minimum rating">
          {RATING_CHOICES.map((choice) => {
            const active = minRating === choice.value;
            return (
              <button
                key={choice.value}
                type="button"
                className={active ? 'chip-btn active' : 'chip-btn'}
                aria-pressed={active}
                onClick={() => onMinRatingChange(choice.value)}
              >
                {choice.label}
              </button>
            );
          })}
        </div>
      </section>

      {topTags.length > 0 ? (
        <section className="facet-section">
          <h3>Material &amp; craft</h3>
          <div className="tag-cloud" role="group" aria-label="Filter by tag">
            {topTags.map((entry) => {
              const active = selectedTag === entry.tag;
              return (
                <button
                  key={entry.tag}
                  type="button"
                  className={active ? 'chip-btn active' : 'chip-btn'}
                  aria-pressed={active}
                  onClick={() => onTagChange(active ? null : entry.tag)}
                >
                  {entry.tag} ({entry.count})
                </button>
              );
            })}
          </div>
        </section>
      ) : null}
    </aside>
  );
}
