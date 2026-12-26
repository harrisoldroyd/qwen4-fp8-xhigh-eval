import { describe, expect, it } from 'vitest';
import { clampQuantity } from '../../src/lib/quantity';
import { mergeCartItems } from '../../src/lib/cartMath';
import { cartItem } from '../helpers';

describe('regression d14: clampQuantity enforces the per-order maximum', () => {
  it('clamps quantities above maxQuantity down to maxQuantity', () => {
    expect(clampQuantity(100, 8)).toBe(8);
    expect(clampQuantity(9, 8)).toBe(8);
    expect(clampQuantity(8, 8)).toBe(8);
  });

  it('still enforces the minimum and truncates fractions', () => {
    expect(clampQuantity(0, 8)).toBe(1);
    expect(clampQuantity(-3, 8)).toBe(1);
    expect(clampQuantity(5.9, 8)).toBe(5);
    expect(clampQuantity(NaN, 8)).toBe(1);
  });

  it('mergeCartItems never exceeds maxQuantity', () => {
    const merged = mergeCartItems(
      [cartItem('aurora-mug', 5)],
      [
        {
          productId: 'aurora-mug',
          name: 'Aurora Enamel Mug',
          priceCents: 1800,
          quantity: 5,
          maxQuantity: 8,
        },
      ],
    );
    expect(merged).toHaveLength(1);
    expect(merged[0].quantity).toBe(8);
  });
});
