import { useState, type FormEvent } from 'react';
import { PRODUCTS } from '../../api/fixtures';
import { decodeWishlistShareCode, encodeWishlistShareCode } from './wishlistStorage';
import { useWishlist } from './WishlistProvider';

export function WishlistSharePanel() {
  const { items, addToWishlist, isSaved } = useWishlist();
  const [importCode, setImportCode] = useState('');
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const shareCode = encodeWishlistShareCode(items);

  function handleCopyShareCode() {
    if (!shareCode) {
      return;
    }
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(shareCode).catch(() => {});
    }
    setStatusMessage(`Copied list code (${items.length} ${items.length === 1 ? 'item' : 'items'}).`);
  }

  function handleImport(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const ids = decodeWishlistShareCode(importCode);
    if (ids.length === 0) {
      setStatusMessage('Enter a comma-separated list of product IDs to import.');
      return;
    }

    let addedCount = 0;
    let unknownCount = 0;
    let alreadySavedCount = 0;

    for (const id of ids) {
      const product = PRODUCTS.find((candidate) => candidate.id === id);
      if (!product) {
        unknownCount += 1;
        continue;
      }
      if (isSaved(product.id)) {
        alreadySavedCount += 1;
        continue;
      }
      addToWishlist({ ...product, tags: [...product.tags] });
      addedCount += 1;
    }

    const parts: string[] = [];
    if (addedCount > 0) {
      parts.push(`Imported ${addedCount} ${addedCount === 1 ? 'piece' : 'pieces'}`);
    }
    if (alreadySavedCount > 0) {
      parts.push(`${alreadySavedCount} already saved`);
    }
    if (unknownCount > 0) {
      parts.push(`${unknownCount} unrecognised`);
    }
    setStatusMessage(parts.length > 0 ? `${parts.join(' · ')}.` : 'Nothing imported.');
    if (addedCount > 0) {
      setImportCode('');
    }
  }

  return (
    <section className="wishlist-share" aria-label="Share or import wishlist" data-testid="wishlist-share">
      <div className="wishlist-share-head">
        <h3>Share or import list</h3>
        {shareCode ? (
          <button type="button" className="link-button small" onClick={handleCopyShareCode}>
            Copy code
          </button>
        ) : null}
      </div>
      {shareCode ? (
        <p className="muted small">
          Code: <code data-testid="wishlist-share-code">{shareCode}</code>
        </p>
      ) : null}
      <form className="wishlist-import-form" onSubmit={handleImport}>
        <label className="field">
          <span>Import list code</span>
          <input
            type="text"
            value={importCode}
            onChange={(event) => setImportCode(event.target.value)}
            placeholder="aurora-mug,brass-ruler"
          />
        </label>
        <button
          type="submit"
          className="button small-btn"
          disabled={importCode.trim().length === 0}
        >
          Import
        </button>
      </form>
      {statusMessage ? (
        <p className="muted small" role="status">
          {statusMessage}
        </p>
      ) : null}
    </section>
  );
}
