export function formatCurrency(amount: number, currency = 'USD'): string {
  // Round (not floor) to whole cents: Math.floor truncates values whose binary
  // float representation sits just below the cent boundary (e.g. 0.29 -> 0.28).
  const normalized = Math.round(amount * 100) / 100;
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency,
  }).format(normalized);
}

export function formatCents(cents: number, currency = 'USD'): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency,
  }).format(Math.round(cents) / 100);
}

export function formatDate(isoDate: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(new Date(isoDate));
}
