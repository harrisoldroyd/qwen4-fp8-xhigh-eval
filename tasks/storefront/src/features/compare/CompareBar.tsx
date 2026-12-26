import { MAX_COMPARE_ITEMS, useCompare } from './CompareProvider';

export function CompareBar() {
  const { items, removeFromCompare, clearCompare, openModal } = useCompare();

  if (items.length === 0) {
    return null;
  }

  return (
    <div
      className="compare-bar"
      role="region"
      aria-label="Product comparison tray"
      data-testid="compare-bar"
    >
      <div className="compare-bar-inner">
        <div className="compare-bar-items">
          <span className="eyebrow compare-count">
            Compare ({items.length}/{MAX_COMPARE_ITEMS})
          </span>
          <ul className="compare-chip-list">
            {items.map((product) => (
              <li key={product.id} className="compare-chip">
                <span
                  className="compare-chip-dot"
                  style={{ backgroundColor: product.accent }}
                  aria-hidden="true"
                />
                <span>{product.name}</span>
                <button
                  type="button"
                  className="compare-chip-remove"
                  onClick={() => removeFromCompare(product.id)}
                  aria-label={`Remove ${product.name} from comparison`}
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
        </div>
        <div className="compare-bar-actions">
          <button
            type="button"
            className="button primary"
            disabled={items.length < 2}
            onClick={openModal}
            data-testid="open-compare-modal"
          >
            Compare side-by-side
          </button>
          <button type="button" className="link-button" onClick={clearCompare}>
            Clear
          </button>
        </div>
      </div>
    </div>
  );
}
