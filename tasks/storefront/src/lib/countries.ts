import type { Address } from '../api/types';

export interface Country {
  code: string;
  name: string;
}

export const SHIPPING_COUNTRIES: Country[] = [
  { code: 'GB', name: 'United Kingdom' },
  { code: 'US', name: 'United States' },
  { code: 'CA', name: 'Canada' },
  { code: 'DE', name: 'Germany' },
  { code: 'FR', name: 'France' },
  { code: 'NL', name: 'Netherlands' },
  { code: 'IE', name: 'Ireland' },
];

export const DEFAULT_SHIPPING_COUNTRY = 'GB';

export function createEmptyAddress(): Address {
  return {
    fullName: '',
    email: '',
    street: '',
    city: '',
    region: '',
    postcode: '',
    country: DEFAULT_SHIPPING_COUNTRY,
  };
}

