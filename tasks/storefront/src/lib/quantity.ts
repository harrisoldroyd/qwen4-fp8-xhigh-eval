export const MIN_QUANTITY = 1;

export function clampQuantity(quantity: number, maxQuantity: number): number {
  const whole = Number.isFinite(quantity) ? Math.trunc(quantity) : MIN_QUANTITY;
  if (maxQuantity < MIN_QUANTITY) {
    return MIN_QUANTITY;
  }
  return Math.min(maxQuantity, Math.max(MIN_QUANTITY, whole));
}
