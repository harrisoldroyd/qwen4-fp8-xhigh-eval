import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useCart } from '../../state/CartProvider';
import { useToast } from '../facets/ToastCenter';
import { buildComparisonSummary } from './compareMetrics';
import { useCompare } from './CompareProvider';

export function CompareModal() {
  const { items, modalOpen, closeModal, removeFromCompare } = useCompare();
  const { addItem } = useCart();
  const { notify } = useToast();
  const [differencesOnly, setDifferencesOnly] = useState(false);
  const [addingId, setAddingId] = useState<string | null>(null);

  useEffect(() => {
    if (!modalOpen) {
      return;
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        closeModal();
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [modalOpen, closeModal]);

  const summary = useMemo(() => buildComparisonSummary(items), [items]);
  const visibleRows = useMemo(
    () => (differencesOnly ? summary.rows.filter((row) => !row.allEqual) : summary.rows),
    [summary.rows, differencesOnly],
  );

  if (!modalOpen || items.length < 2) {
    return null;
  }

  async function handleAdd(productId: string) {
    const product = items.find((item) => item.id === productId);
    if (!product) {
      return;
    }
    setAddingId(productId);
    const ok = await addItem(product, 1);
    setAddingId(null);
    if (ok) {
      notify({ title: `Added ${product.name} to cart`, tone: 'success' });
    } else {
      notify({ title: `Could not add ${product.name}`, tone: 'error' });
    }
  }

  return (
    <div className="modal-backdrop" data-testid="compare-modal-backdrop">
      <div
        className="compare-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Compare products"
        data-testid="compare-modal"
      >
        <div className="modal-header">
          <div>
            <p className="eyebrow">Side-by-side specifications</p>
            <h2>Comparing {items.length} pieces</h2>
          </div>
          <div className="modal-header-controls">
            <label className="checkbox-field compact">
              <input
                type="checkbox"
                checked={differencesOnly}
                onChange={(event) => setDifferencesOnly(event.target.checked)}
              />
              <span>Highlight differences only</span>
            </label>
            <button
              type="button"
              className="link-button"
              onClick={closeModal}
              aria-label="Close comparison modal"
            >
              Close
            </button>
          </div>
        </div>

        {summary.sharedTags.length > 0 ? (
          <p className="muted small">
            Shared attributes: <strong>{summary.sharedTags.join(', ')}</strong>
          </p>
        ) : null}

        <div className="compare-table-wrap">
          <table className="compare-table">
            <thead>
              <tr>
                <th scope="col">Specification</th>
                {items.map((product) => (
                  <th key={product.id} scope="col">
                    <div className="compare-col-head">
                      <Link to={`/product/${product.id}`} onClick={closeModal}>
                        {product.name}
                      </Link>
                      {summary.bestValueId === product.id ? (
                        <span className="status-pill winner-pill">Best value</span>
                      ) : null}
                      <button
                        type="button"
                        className="link-button small danger"
                        onClick={() => removeFromCompare(product.id)}
                      >
                        Remove
                      </button>
                    </div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {visibleRows.map((row) => (
                <tr key={row.key}>
                  <th scope="row">{row.label}</th>
                  {row.cells.map((cell) => (
                    <td
                      key={cell.productId}
                      className={cell.highlight === 'best' ? 'compare-cell-best' : undefined}
                    >
                      {cell.display}
                    </td>
                  ))}
                </tr>
              ))}
              <tr>
                <th scope="row">Action</th>
                {items.map((product) => (
                  <td key={product.id}>
                    <button
                      type="button"
                      className="button primary small-btn"
                      disabled={product.stock <= 0 || addingId === product.id}
                      onClick={() => void handleAdd(product.id)}
                    >
                      {addingId === product.id ? 'Adding…' : 'Add to cart'}
                    </button>
                  </td>
                ))}
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
