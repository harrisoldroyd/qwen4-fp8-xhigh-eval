import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../api/client';
import type { Product } from '../api/types';
import { ActiveFilterChips } from '../features/facets/ActiveFilterChips';
import { FacetSidebar } from '../features/facets/FacetSidebar';
import {
  DEFAULT_FACET_STATE,
  DEFAULT_PAGE_SIZE,
  mergeFilterParams,
  paginateSlice,
  parseFilterParams,
  parsePageParam,
  withPageParam,
  type CatalogueFacetState,
} from '../features/facets/filterQuerySync';
import { PaginationBar } from '../features/facets/PaginationBar';
import { EMPTY_PRICE_RANGE, matchesPriceRange } from '../features/facets/priceHistogram';
import { RecentlyViewedStrip } from '../features/facets/RecentlyViewedStrip';
import { perfMetrics } from '../features/telemetry/perfMetrics';
import { useTelemetry } from '../features/telemetry/TelemetryProvider';
import { ALL_CATEGORIES, categoryOptions } from '../lib/filtering';
import { SORT_OPTIONS, sortProducts, type SortOption } from '../lib/sorting';
import { ProductCard } from './ProductCard';

export function ProductList() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { track } = useTelemetry();
  const [products, setProducts] = useState<Product[]>([]);
  const [categories, setCategories] = useState<{ value: string; label: string }[]>([
    { value: ALL_CATEGORIES, label: 'All categories' },
  ]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const facetState = useMemo(() => parseFilterParams(searchParams), [searchParams]);
  const page = parsePageParam(searchParams);
  const { filters, sort, priceRange, minRating, tag } = facetState;

  function applyFacetState(next: CatalogueFacetState, reason: string) {
    // Changing filters invalidates the current page: reset to page 1 so a
    // stale ?page=N cannot leave an empty results grid.
    setSearchParams((prev) => withPageParam(mergeFilterParams(prev, next), 1), { replace: true });
    track('catalogue', `filter.${reason}`, {
      category: next.filters.category,
      hasQuery: next.filters.query.trim().length > 0,
      sort: next.sort,
    });
  }

  function handlePageChange(nextPage: number) {
    setSearchParams((prev) => withPageParam(prev, nextPage), { replace: true });
    track('catalogue', 'pagination.changed', { page: nextPage });
  }

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    const requestFilters = {
      category: filters.category,
      query: filters.query,
      inStockOnly: filters.inStockOnly,
    };
    perfMetrics
      .measureAsync('catalogue.fetch', () => api.listProducts(requestFilters))
      .then((next) => {
        if (!active) {
          return;
        }
        setProducts(next);
        if (
          requestFilters.category === ALL_CATEGORIES &&
          !requestFilters.query &&
          !requestFilters.inStockOnly
        ) {
          setCategories(categoryOptions(next));
        }
        setLoading(false);
      })
      .catch((caught: unknown) => {
        if (!active) {
          return;
        }
        setError(caught instanceof Error ? caught.message : 'Could not load the catalogue.');
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [filters.category, filters.query, filters.inStockOnly]);

  const refined = useMemo(
    () =>
      products.filter((product) => {
        if (!matchesPriceRange(product.priceCents, priceRange)) {
          return false;
        }
        if (minRating > 0 && product.rating < minRating) {
          return false;
        }
        if (tag && !product.tags.some((entry) => entry.toLowerCase() === tag)) {
          return false;
        }
        return true;
      }),
    [products, priceRange, minRating, tag],
  );

  const visible = useMemo(() => sortProducts(refined, sort), [refined, sort]);
  const pageSlice = useMemo(
    () => paginateSlice(visible, page, DEFAULT_PAGE_SIZE),
    [visible, page],
  );

  function resetAllFilters() {
    setSearchParams(
      (prev) => withPageParam(mergeFilterParams(prev, DEFAULT_FACET_STATE), 1),
      { replace: true },
    );
    track('catalogue', 'filter.reset', {});
  }

  return (
    <section className="catalogue">
      <div className="catalogue-heading">
        <div>
          <p className="eyebrow">Autumn collection</p>
          <h1>Tools and goods that earn their keep.</h1>
          <p className="lede">
            Small-batch pieces for the kitchen, the desk and the road. Built to be used, repaired
            and kept.
          </p>
        </div>
      </div>

      <div className="filters" role="search">
        <label className="field">
          <span>Search products</span>
          <input
            type="search"
            value={filters.query}
            onChange={(event) =>
              applyFacetState(
                {
                  ...facetState,
                  filters: { ...filters, query: event.target.value },
                },
                'query',
              )
            }
            placeholder="Mug, linen, brass…"
          />
        </label>
        <label className="field">
          <span>Category</span>
          <select
            value={filters.category}
            onChange={(event) =>
              applyFacetState(
                {
                  ...facetState,
                  filters: { ...filters, category: event.target.value },
                },
                'category',
              )
            }
          >
            {categories.map((category) => (
              <option key={category.value} value={category.value}>
                {category.label}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Sort by</span>
          <select
            value={sort}
            onChange={(event) =>
              applyFacetState(
                {
                  ...facetState,
                  sort: event.target.value as SortOption,
                },
                'sort',
              )
            }
          >
            {SORT_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <label className="checkbox-field">
          <input
            type="checkbox"
            checked={filters.inStockOnly}
            onChange={(event) =>
              applyFacetState(
                {
                  ...facetState,
                  filters: { ...filters, inStockOnly: event.target.checked },
                },
                'in_stock',
              )
            }
          />
          <span>In stock only</span>
        </label>
      </div>

      <ActiveFilterChips
        state={facetState}
        onClearQuery={() =>
          applyFacetState(
            { ...facetState, filters: { ...filters, query: '' } },
            'clear_query',
          )
        }
        onClearCategory={() =>
          applyFacetState(
            { ...facetState, filters: { ...filters, category: ALL_CATEGORIES } },
            'clear_category',
          )
        }
        onClearInStock={() =>
          applyFacetState(
            { ...facetState, filters: { ...filters, inStockOnly: false } },
            'clear_stock',
          )
        }
        onClearPriceRange={() =>
          applyFacetState({ ...facetState, priceRange: EMPTY_PRICE_RANGE }, 'clear_price')
        }
        onClearMinRating={() => applyFacetState({ ...facetState, minRating: 0 }, 'clear_rating')}
        onClearTag={() => applyFacetState({ ...facetState, tag: null }, 'clear_tag')}
        onResetAll={resetAllFilters}
      />

      <div className="results-line">
        <span>
          {visible.length} {visible.length === 1 ? 'piece' : 'pieces'}
        </span>
        <button type="button" className="link-button" onClick={resetAllFilters}>
          Reset filters
        </button>
      </div>

      <div className="catalogue-layout">
        <FacetSidebar
          products={products}
          priceRange={priceRange}
          minRating={minRating}
          selectedTag={tag}
          onPriceRangeChange={(nextRange) =>
            applyFacetState({ ...facetState, priceRange: nextRange }, 'price')
          }
          onMinRatingChange={(nextRating) =>
            applyFacetState({ ...facetState, minRating: nextRating }, 'rating')
          }
          onTagChange={(nextTag) => applyFacetState({ ...facetState, tag: nextTag }, 'tag')}
          onClearFacets={() =>
            applyFacetState(
              { ...facetState, priceRange: EMPTY_PRICE_RANGE, minRating: 0, tag: null },
              'clear_facets',
            )
          }
        />

        <div className="catalogue-results">
          {loading ? <p className="status-panel">Loading the collection…</p> : null}
          {error ? (
            <div className="status-panel error" role="alert">
              <p>{error}</p>
            </div>
          ) : null}
          {!loading && !error && visible.length === 0 ? (
            <div className="status-panel">
              <h2>No pieces match those filters.</h2>
              <p>Try a broader search or reset the category.</p>
            </div>
          ) : null}
          <div className="product-grid" data-testid="product-grid">
            {pageSlice.pageItems.map((product) => (
              <ProductCard key={product.id} product={product} />
            ))}
          </div>
          <PaginationBar
            page={pageSlice.page}
            totalPages={pageSlice.totalPages}
            totalItems={pageSlice.totalItems}
            startOffset={pageSlice.startOffset}
            endOffset={pageSlice.endOffset}
            onPageChange={handlePageChange}
          />
        </div>
      </div>

      <RecentlyViewedStrip />
    </section>
  );
}
