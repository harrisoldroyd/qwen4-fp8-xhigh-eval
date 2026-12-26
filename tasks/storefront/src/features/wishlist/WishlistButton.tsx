import type { MouseEvent } from 'react';
import type { Product } from '../../api/types';
import { useWishlist } from './WishlistProvider';

interface WishlistButtonProps {
  product: Product;
  variant?: 'card' | 'detail';
}

export function WishlistButton({ product, variant = 'card' }: WishlistButtonProps) {
  const { isSaved, toggleItem } = useWishlist();
  const saved = isSaved(product.id);

  function handleClick(event: MouseEvent<HTMLButtonElement>) {
    event.preventDefault();
    event.stopPropagation();
    toggleItem(product);
  }

  return (
    <button
      type="button"
      className={
        variant === 'detail'
          ? saved
            ? 'button wishlist-btn saved'
            : 'button wishlist-btn'
          : saved
            ? 'card-action-btn saved'
            : 'card-action-btn'
      }
      aria-pressed={saved}
      aria-label={saved ? `Remove ${product.name} from wishlist` : `Save ${product.name} to wishlist`}
      onClick={handleClick}
    >
      <span aria-hidden="true">{saved ? '♥' : '♡'}</span>
      <span>{saved ? 'Saved' : 'Save'}</span>
    </button>
  );
}
