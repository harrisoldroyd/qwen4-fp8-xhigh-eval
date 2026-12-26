import type { Address } from '../../api/types';
import { SHIPPING_COUNTRIES } from '../../lib/countries';

export type ShippingZoneId = 'uk_domestic' | 'europe' | 'north_america' | 'international';

export interface ShippingZoneInfo {
  id: ShippingZoneId;
  label: string;
  standardDays: [number, number];
  expressDays: [number, number];
  carrier: string;
}

const EUROPE_CODES = new Set(['DE', 'FR', 'NL', 'IE', 'BE', 'ES', 'IT', 'SE', 'DK', 'CH']);
const NORTH_AMERICA_CODES = new Set(['US', 'CA', 'MX']);

const ZONE_TABLE: Record<ShippingZoneId, ShippingZoneInfo> = {
  uk_domestic: {
    id: 'uk_domestic',
    label: 'United Kingdom',
    standardDays: [2, 4],
    expressDays: [1, 2],
    carrier: 'Royal Mail Tracked',
  },
  europe: {
    id: 'europe',
    label: 'Continental Europe',
    standardDays: [3, 6],
    expressDays: [1, 3],
    carrier: 'DHL Parcel Europe',
  },
  north_america: {
    id: 'north_america',
    label: 'North America',
    standardDays: [4, 7],
    expressDays: [2, 3],
    carrier: 'FedEx International Connect',
  },
  international: {
    id: 'international',
    label: 'Rest of World',
    standardDays: [6, 10],
    expressDays: [3, 5],
    carrier: 'DHL Express Worldwide',
  },
};

export function resolveCountryName(code: string): string {
  const upper = code.trim().toUpperCase();
  return SHIPPING_COUNTRIES.find((country) => country.code === upper)?.name ?? upper;
}

export function resolveShippingZone(countryCode: string): ShippingZoneInfo {
  const upper = countryCode.trim().toUpperCase();
  if (upper === 'GB') {
    return ZONE_TABLE.uk_domestic;
  }
  if (EUROPE_CODES.has(upper)) {
    return ZONE_TABLE.europe;
  }
  if (NORTH_AMERICA_CODES.has(upper)) {
    return ZONE_TABLE.north_america;
  }
  return ZONE_TABLE.international;
}

export function normalizePostcode(postcode: string, countryCode: string): string {
  const compact = postcode.trim().replace(/\s+/g, ' ');
  const upperCountry = countryCode.trim().toUpperCase();
  if (upperCountry === 'GB' || upperCountry === 'CA' || upperCountry === 'IE') {
    return compact.toUpperCase();
  }
  return compact;
}

export function formatAddressLines(address: Address): string[] {
  const lines: string[] = [];
  if (address.fullName.trim()) {
    lines.push(address.fullName.trim());
  }
  if (address.street.trim()) {
    lines.push(address.street.trim());
  }
  const localityParts = [
    address.city.trim(),
    address.region.trim(),
    normalizePostcode(address.postcode, address.country),
  ].filter(Boolean);
  if (localityParts.length > 0) {
    lines.push(localityParts.join(', '));
  }
  if (address.country.trim()) {
    lines.push(resolveCountryName(address.country));
  }
  return lines;
}

export function formatSingleLineAddress(address: Address): string {
  return [
    address.street.trim(),
    address.city.trim(),
    address.region.trim(),
    normalizePostcode(address.postcode, address.country),
    resolveCountryName(address.country),
  ]
    .filter(Boolean)
    .join(', ');
}

export function addressesMatch(a: Address, b: Address): boolean {
  return (
    a.fullName.trim().toLowerCase() === b.fullName.trim().toLowerCase() &&
    a.street.trim().toLowerCase() === b.street.trim().toLowerCase() &&
    a.city.trim().toLowerCase() === b.city.trim().toLowerCase() &&
    a.postcode.trim().toLowerCase() === b.postcode.trim().toLowerCase() &&
    a.country.trim().toUpperCase() === b.country.trim().toUpperCase()
  );
}
