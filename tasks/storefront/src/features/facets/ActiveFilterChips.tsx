import { ALL_CATEGORIES } from '../../lib/filtering';
import { formatCents } from '../../lib/format';
import { EMPTY_PRICE_RANGE, isPriceRangeActive, type PriceRange } from './priceHistogram';
import type { CatalogueFacetState } from './filterQuerySync';

interface ActiveFilterChipsProps {
  state: CatalogueFacetState;
  onClearQuery: () => void;
  onClearCategory: () => void;
  onClearInStock: () => void;
  onClearPriceRange: () => void;
  onClearMinRating: () => void;
  onClearTag: () => void;
  onResetAll: () => void;
}

interface FilterChip {
  id: string;
  label: string;
  onRemove: () => void;
}

function formatPriceRangeLabel(range: PriceRange): string {
  if (range.minCents !== null && range.maxCents !== null) {
    return `${formatCents(range.minCents)} – ${formatCents(range.maxCents)}`;
  }
  if (range.minCents !== null) {
    return `${formatCents(range.minCents)}+`;
  }
  if (range.maxCents !== null) {
    return `Up to ${formatCents(range.maxCents)}`;
  }
  return '';
}

export function buildActiveFilterChips(props: ActiveFilterChipsProps): FilterChip[] {
  const { state } = props;
  const chips: FilterChip[] = [];

  if (state.filters.query.trim()) {
    chips.push({
      id: 'query',
      label: `Search: "${state.filters.query.trim()}"`,
      onRemove: props.onClearQuery,
    });
  }
  if (state.filters.category !== ALL_CATEGORIES) {
    chips.push({
      id: 'category',
      label: `Category: ${state.filters.category}`,
      onRemove: props.onClearCategory,
    });
  }
  if (state.filters.inStockOnly) {
    chips.push({
      id: 'in-stock',
      label: 'In stock only',
      onRemove: props.onClearInStock,
    });
  }
  if (isPriceRangeActive(state.priceRange)) {
    chips.push({
      id: 'price',
      label: `Price: ${formatPriceRangeLabel(state.priceRange)}`,
      onRemove: props.onClearPriceRange,
    });
  }
  if (state.minRating > 0) {
    chips.push({
      id: 'rating',
      label: `Rating: ${state.minRating.toFixed(1)}★+`,
      onRemove: props.onClearMinRating,
    });
  }
  if (state.tag) {
    chips.push({
      id: 'tag',
      label: `Tag: ${state.tag}`,
      onRemove: props.onClearTag,
    });
  }

  return chips;
}

export function ActiveFilterChips(props: ActiveFilterChipsProps) {
  const chips = buildActiveFilterChips(props);
  if (chips.length === 0) {
    return null;
  }

  return (
    <div
      className="active-filter-chips"
      role="region"
      aria-label="Active filters"
      data-testid="active-filter-chips"
    >
      <ul className="chip-list">
        {chips.map((chip) => (
          <li key={chip.id} className="active-chip">
            <span>{chip.label}</span>
            <button
              type="button"
              className="active-chip-remove"
              onClick={chip.onRemove}
              aria-label={`Remove filter ${chip.label}`}
            >
              ×
            </button>
          </li>
        ))}
      </ul>
      {chips.length > 1 ? (
        <button type="button" className="link-button small" onClick={props.onResetAll}>
          Clear all ({chips.length})
        </button>
      ) : null}
    </div>
  );
}

export { EMPTY_PRICE_RANGE };
