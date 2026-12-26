import { useCallback, useEffect, useState } from 'react';
import { MIN_QUANTITY } from '../lib/quantity';

interface QuantityStepperProps {
  value: number;
  max: number;
  onChange: (value: number) => void;
  label?: string;
}

export function QuantityStepper({
  value,
  max,
  onChange,
  label = 'Quantity',
}: QuantityStepperProps) {
  const [quantity, setQuantity] = useState(value);

  useEffect(() => {
    setQuantity(value);
  }, [value]);

  const spokenLabel = label.charAt(0).toLowerCase() + label.slice(1);

  const increment = useCallback(() => {
    const next = Math.min(quantity + 1, max);
    if (next === quantity) {
      return;
    }
    setQuantity(next);
    onChange(next);
  }, [max, onChange]);

  function decrement() {
    const next = Math.max(MIN_QUANTITY, quantity - 1);
    if (next === quantity) {
      return;
    }
    setQuantity(next);
    onChange(next);
  }

  return (
    <div className="quantity-stepper" role="group" aria-label={label}>
      <button
        type="button"
        onClick={decrement}
        disabled={quantity <= MIN_QUANTITY}
        aria-label={`Decrease ${spokenLabel}`}
      >
        −
      </button>
      <output data-testid="quantity-value" aria-live="polite">
        {quantity}
      </output>
      <button
        type="button"
        onClick={increment}
        disabled={quantity >= max}
        aria-label={`Increase ${spokenLabel}`}
      >
        +
      </button>
    </div>
  );
}
