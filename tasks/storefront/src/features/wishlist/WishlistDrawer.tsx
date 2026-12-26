import { useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import { formatCents } from '../../lib/format';
import { useWishlist } from './WishlistProvider';
import { WishlistSharePanel } from './WishlistSharePanel';

export function WishlistDrawer() {
  const {
    items,
    isOpen,
    busy,
    lastError,
    closeDrawer,
    removeFromWishlist,
    clearWishlist,
    moveToCart,
    moveAllToCart,
    clearError,
  } = useWishlist();
  const closeButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    closeButtonRef.current?.focus();
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        closeDrawer();
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, closeDrawer]);

  if (!isOpen) {
    return null;
  }

  const totalValueCents = items.reduce((sum, item) => sum + item.priceCents, 0);

  return (
    <div className="drawer-backdrop" data-testid="wishlist-backdrop">
      <aside
        className="wishlist-drawer"
        role="dialog"
        aria-modal="true"
        aria-label="Saved items"
        data-testid="wishlist-drawer"
      >
        <div className="drawer-header">
          <div>
            <p className="eyebrow">Saved for later</p>
            <h2>Wishlist ({items.length})</h2>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            className="link-button"
            onClick={closeDrawer}
            aria-label="Close wishlist"
          >
            Close
          </button>
        </div>

        {lastError ? (
          <div className="status-panel error" role="alert" data-testid="wishlist-error">
            <p>{lastError}</p>
            <button type="button" className="link-button" onClick={clearError}>
              Dismiss
            </button>
          </div>
        ) : null}

        {items.length === 0 ? (
          <div className="drawer-empty" data-testid="wishlist-empty">
            <p className="muted">You have not saved any pieces yet.</p>
            <p className="muted small">
              Use the Save button on any product card or detail page to collect items here.
            </p>
          </div>
        ) : (
          <>
            <ul className="wishlist-list">
              {items.map((item) => (
                <li
                  key={item.productId}
                  className="wishlist-row"
                  data-testid={`wishlist-item-${item.productId}`}
                >
                  <span
                    className="wishlist-thumb"
                    style={{ background: `linear-gradient(145deg, ${item.accent}, #222831)` }}
                    aria-hidden="true"
                  >
                    {item.name.charAt(0)}
                  </span>
                  <div className="wishlist-info">
                    <Link
                      to={`/product/${item.productId}`}
                      className="wishlist-name"
                      onClick={closeDrawer}
                    >
                      {item.name}
                    </Link>
                    <p className="muted small">
                      {item.category ?? 'Uncategorised'} · {formatCents(item.priceCents)}
                    </p>
                    <div className="wishlist-item-actions">
                      <button
                        type="button"
                        className="button small-btn"
                        disabled={busy}
                        onClick={() => void moveToCart(item.productId)}
                      >
                        Move to cart
                      </button>
                      <button
                        type="button"
                        className="link-button danger small"
                        disabled={busy}
                        onClick={() => removeFromWishlist(item.productId)}
                        aria-label={`Remove ${item.name} from wishlist`}
                      >
                        Remove
                      </button>
                    </div>
                  </div>
                </li>
              ))}
            </ul>

            <div className="drawer-footer">
              <div className="wishlist-summary">
                <span className="muted">Estimated total</span>
                <strong>{formatCents(totalValueCents)}</strong>
              </div>
              <div className="drawer-footer-actions">
                <button
                  type="button"
                  className="button primary"
                  disabled={busy}
                  data-testid="wishlist-move-all"
                  onClick={() => void moveAllToCart()}
                >
                  {busy ? 'Moving…' : 'Move all to cart'}
                </button>
                <button
                  type="button"
                  className="link-button danger"
                  disabled={busy}
                  onClick={clearWishlist}
                >
                  Clear list
                </button>
              </div>
            </div>
          </>
        )}
        <WishlistSharePanel />
      </aside>
    </div>
  );
}
