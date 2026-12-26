import { describe, expect, it } from 'vitest';
import { formatCents, formatCurrency } from '../../src/lib/format';

describe('regression d8: currency formatting rounds to the exact cent', () => {
  it('renders values whose float representation sits below the cent boundary', () => {
    // 0.29 is stored as 0.28999999999999998; Math.floor used to render $0.28.
    expect(formatCurrency(0.29)).toBe('$0.29');
    expect(formatCents(29)).toBe('$0.29');
    expect(formatCents(201)).toBe('$2.01');
    expect(formatCents(226)).toBe('$2.26');
  });

  it('matches exact cent values across a wide range', () => {
    for (let cents = 1; cents <= 20000; cents++) {
      const rendered = formatCents(cents);
      const parsed = Math.round(parseFloat(rendered.replace(/[^0-9.]/g, '')) * 100);
      expect(parsed).toBe(cents);
    }
  });

  it('keeps whole-dollar amounts intact', () => {
    expect(formatCents(1800)).toBe('$18.00');
    expect(formatCents(0)).toBe('$0.00');
  });
});
