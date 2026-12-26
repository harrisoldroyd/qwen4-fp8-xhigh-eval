import type { MouseEvent } from 'react';
import type { Product } from '../../api/types';
import { useCompare } from './CompareProvider';

interface CompareToggleButtonProps {
  product: Product;
  variant?: 'card' | 'detail';
}

export function CompareToggleButton({ product, variant = 'card' }: CompareToggleButtonProps) {
  const { isComparing, toggleCompare } = useCompare();
  const active = isComparing(product.id);

  function handleClick(event: MouseEvent<HTMLButtonElement>) {
    event.preventDefault();
    event.stopPropagation();
    toggleCompare(product);
  }

  return (
    <button
      type="button"
      className={
        variant === 'detail'
          ? active
            ? 'button compare-btn active'
            : 'button compare-btn'
          : active
            ? 'card-action-btn active'
            : 'card-action-btn'
      }
      aria-pressed={active}
      aria-label={
        active
          ? `Remove ${product.name} from comparison`
          : `Compare ${product.name}`
      }
      onClick={handleClick}
    >
      {active ? 'Comparing' : 'Compare'}
    </button>
  );
}
