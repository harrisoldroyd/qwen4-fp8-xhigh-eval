import type { CartItem } from '../api/types';
import { formatCents } from '../lib/format';
import { QuantityStepper } from './QuantityStepper';

interface CartRowProps {
  item: CartItem;
  onQuantityChange: (productId: string, quantity: number) => void;
  onRemove: (productId: string) => void;
}

export function CartRow({ item, onQuantityChange, onRemove }: CartRowProps) {
  return (
    <tr data-testid={`cart-row-${item.productId}`}>
      <td>
        <div className="cart-item-name">
          <span className="cart-thumb" aria-hidden="true">
            {item.name.charAt(0)}
          </span>
          <div>
            <strong>{item.name}</strong>
            <p className="muted">{formatCents(item.priceCents)} each</p>
          </div>
        </div>
      </td>
      <td>
        <QuantityStepper
          value={item.quantity}
          max={item.maxQuantity}
          onChange={(quantity) => onQuantityChange(item.productId, quantity)}
          label={`Quantity for ${item.name}`}
        />
      </td>
      <td className="numeric" data-testid={`line-total-${item.productId}`}>
        {formatCents(item.priceCents * item.quantity)}
      </td>
      <td className="numeric">
        <button
          type="button"
          className="link-button danger"
          onClick={() => onRemove(item.productId)}
          aria-label={`Remove ${item.name}`}
        >
          Remove
        </button>
      </td>
    </tr>
  );
}
