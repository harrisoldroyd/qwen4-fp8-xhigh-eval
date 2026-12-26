import type { CartItem, ShippingMethod } from '../../api/types';
import { resolveShippingZone, type ShippingZoneId } from './addressFormatter';

export interface DispatchGuidance {
  zoneId: ShippingZoneId;
  customsRequired: boolean;
  customsNote: string;
  packagingNote: string;
  cutoffNote: string;
  signatureRequired: boolean;
}

const FRAGILE_KEYWORDS = ['ceramic', 'enamel', 'pour-over', 'mug'];
const DISPATCH_CUTOFF_HOUR_UTC = 14;
const SIGNATURE_THRESHOLD_CENTS = 7500;

export function containsFragileGoods(items: CartItem[]): boolean {
  return items.some((item) => {
    const lower = `${item.productId} ${item.name}`.toLowerCase();
    return FRAGILE_KEYWORDS.some((keyword) => lower.includes(keyword));
  });
}

export function describeDispatchCutoff(referenceDate = new Date()): string {
  const day = referenceDate.getUTCDay();
  const hour = referenceDate.getUTCHours();

  if (day === 0 || day === 6) {
    return 'Orders placed over the weekend dispatch on Monday morning.';
  }
  if (hour < DISPATCH_CUTOFF_HOUR_UTC) {
    const remainingHours = DISPATCH_CUTOFF_HOUR_UTC - hour;
    return `Same-day studio dispatch available (within ${remainingHours}h of 14:00 UTC cutoff).`;
  }
  return 'Dispatches on the next working morning after 14:00 UTC.';
}

export function buildDispatchGuidance(
  items: CartItem[],
  countryCode: string,
  shippingMethod: ShippingMethod,
  subtotalCents: number,
  referenceDate = new Date(),
): DispatchGuidance {
  const zone = resolveShippingZone(countryCode);
  const fragile = containsFragileGoods(items);
  const signatureRequired =
    shippingMethod === 'express' || subtotalCents >= SIGNATURE_THRESHOLD_CENTS;

  let customsRequired = false;
  let customsNote = 'Domestic UK parcel — no customs declaration needed.';
  if (zone.id === 'europe') {
    customsRequired = true;
    customsNote = 'Includes commercial invoice and IOSS paperwork for smooth EU clearance.';
  } else if (zone.id === 'north_america') {
    customsRequired = true;
    customsNote = 'Includes electronic customs declaration; duties depend on local thresholds.';
  } else if (zone.id === 'international') {
    customsRequired = true;
    customsNote = 'International customs forms prepared automatically at dispatch.';
  }

  const packagingNote = fragile
    ? 'Double-walled kraft carton with moulded pulp protection for ceramic/enamel pieces.'
    : 'Recycled kraft mailer or corrugated box sealed with paper tape.';

  return {
    zoneId: zone.id,
    customsRequired,
    customsNote,
    packagingNote,
    cutoffNote: describeDispatchCutoff(referenceDate),
    signatureRequired,
  };
}
