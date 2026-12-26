import type { Product } from "../types.ts";
import type { ProductRepository } from "../repositories.ts";
import { NotFoundError, ValidationError } from "../errors.ts";
import { roundCurrency } from "../utils.ts";

export type ShippingZoneCode =
  | "US_LOCAL"
  | "US_REGIONAL"
  | "US_NATIONAL"
  | "US_NONCONTIGUOUS"
  | "CA_MX"
  | "INTL_TIER1"
  | "INTL_TIER2";

export type ShippingServiceLevel = "standard" | "expedited" | "overnight";

export interface ShippingDestination {
  country: string;
  region?: string;
  postalCode?: string;
}

export interface ShippingQuoteItem {
  productId: string;
  quantity: number;
}

export interface ShippingQuoteRequest {
  destination: ShippingDestination;
  items: ShippingQuoteItem[];
  subtotal?: number;
}

export interface ParcelEstimate {
  itemCount: number;
  actualWeightKg: number;
  dimensionalWeightKg: number;
  billableWeightKg: number;
  parcelCount: number;
  oversized: boolean;
}

export interface ShippingRateOption {
  serviceLevel: ShippingServiceLevel;
  carrier: string;
  zone: ShippingZoneCode;
  baseRate: number;
  weightSurcharge: number;
  handlingSurcharge: number;
  fuelSurcharge: number;
  freeShippingApplied: boolean;
  total: number;
  currency: "USD";
  estimatedBusinessDays: { min: number; max: number };
  estimatedDeliveryDate: { earliest: string; latest: string };
}

export interface ShippingQuoteResponse {
  zone: ShippingZoneCode;
  destination: {
    country: string;
    region: string | null;
    postalCode: string | null;
  };
  subtotal: number;
  parcel: ParcelEstimate;
  options: ShippingRateOption[];
}

interface ZoneRateRule {
  baseByService: Record<ShippingServiceLevel, number>;
  perKgByService: Record<ShippingServiceLevel, number>;
  fuelRate: number;
  freeStandardThreshold: number | null;
  transitDays: Record<ShippingServiceLevel, { min: number; max: number }>;
  supportsOvernight: boolean;
}

const ZONE_RULES: Record<ShippingZoneCode, ZoneRateRule> = {
  US_LOCAL: {
    baseByService: { standard: 5.5, expedited: 11.5, overnight: 22.0 },
    perKgByService: { standard: 0.9, expedited: 1.75, overnight: 3.1 },
    fuelRate: 0.04,
    freeStandardThreshold: 75,
    transitDays: {
      standard: { min: 2, max: 3 },
      expedited: { min: 1, max: 2 },
      overnight: { min: 1, max: 1 },
    },
    supportsOvernight: true,
  },
  US_REGIONAL: {
    baseByService: { standard: 7.25, expedited: 14.0, overnight: 26.5 },
    perKgByService: { standard: 1.15, expedited: 2.1, overnight: 3.6 },
    fuelRate: 0.045,
    freeStandardThreshold: 75,
    transitDays: {
      standard: { min: 3, max: 5 },
      expedited: { min: 2, max: 3 },
      overnight: { min: 1, max: 1 },
    },
    supportsOvernight: true,
  },
  US_NATIONAL: {
    baseByService: { standard: 8.95, expedited: 16.5, overnight: 31.0 },
    perKgByService: { standard: 1.45, expedited: 2.55, overnight: 4.25 },
    fuelRate: 0.05,
    freeStandardThreshold: 100,
    transitDays: {
      standard: { min: 4, max: 7 },
      expedited: { min: 2, max: 3 },
      overnight: { min: 1, max: 2 },
    },
    supportsOvernight: true,
  },
  US_NONCONTIGUOUS: {
    baseByService: { standard: 14.5, expedited: 24.0, overnight: 42.0 },
    perKgByService: { standard: 2.4, expedited: 3.8, overnight: 5.9 },
    fuelRate: 0.065,
    freeStandardThreshold: 150,
    transitDays: {
      standard: { min: 6, max: 9 },
      expedited: { min: 3, max: 5 },
      overnight: { min: 2, max: 3 },
    },
    supportsOvernight: true,
  },
  CA_MX: {
    baseByService: { standard: 16.0, expedited: 29.0, overnight: 48.0 },
    perKgByService: { standard: 2.9, expedited: 4.5, overnight: 7.0 },
    fuelRate: 0.07,
    freeStandardThreshold: 200,
    transitDays: {
      standard: { min: 6, max: 10 },
      expedited: { min: 3, max: 5 },
      overnight: { min: 2, max: 3 },
    },
    supportsOvernight: false,
  },
  INTL_TIER1: {
    baseByService: { standard: 24.0, expedited: 44.0, overnight: 75.0 },
    perKgByService: { standard: 4.2, expedited: 6.8, overnight: 10.5 },
    fuelRate: 0.08,
    freeStandardThreshold: null,
    transitDays: {
      standard: { min: 8, max: 14 },
      expedited: { min: 4, max: 7 },
      overnight: { min: 3, max: 4 },
    },
    supportsOvernight: false,
  },
  INTL_TIER2: {
    baseByService: { standard: 32.0, expedited: 58.0, overnight: 95.0 },
    perKgByService: { standard: 5.5, expedited: 8.75, overnight: 13.0 },
    fuelRate: 0.09,
    freeStandardThreshold: null,
    transitDays: {
      standard: { min: 10, max: 18 },
      expedited: { min: 5, max: 9 },
      overnight: { min: 4, max: 6 },
    },
    supportsOvernight: false,
  },
};

const TIER1_COUNTRIES = new Set([
  "GB",
  "UK",
  "DE",
  "FR",
  "NL",
  "BE",
  "ES",
  "IT",
  "SE",
  "NO",
  "DK",
  "IE",
  "CH",
  "AT",
  "JP",
  "KR",
  "SG",
  "AU",
  "NZ",
]);

const NONCONTIGUOUS_US_REGIONS = new Set(["AK", "HI", "PR", "GU", "VI", "AS", "MP"]);
const LOCAL_PREFIXES = new Set(["9", "8"]);
const REGIONAL_PREFIXES = new Set(["5", "6", "7"]);

const MAX_PARCEL_WEIGHT_KG = 15;
const OVERSIZE_VOLUME_CM3 = 28_000;
const DIM_DIVISOR = 5_000;

export function resolveShippingZone(destination: ShippingDestination): ShippingZoneCode {
  const country = destination.country.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(country)) {
    throw new ValidationError("destination.country must be a two-letter ISO country code");
  }

  if (country === "US") {
    const region = destination.region?.trim().toUpperCase() ?? "";
    if (NONCONTIGUOUS_US_REGIONS.has(region)) {
      return "US_NONCONTIGUOUS";
    }
    const postal = destination.postalCode?.trim() ?? "";
    if (postal.startsWith("995") || postal.startsWith("996") || postal.startsWith("997") || postal.startsWith("967") || postal.startsWith("968")) {
      return "US_NONCONTIGUOUS";
    }
    const leadDigit = postal.charAt(0);
    if (LOCAL_PREFIXES.has(leadDigit)) return "US_LOCAL";
    if (REGIONAL_PREFIXES.has(leadDigit)) return "US_REGIONAL";
    return "US_NATIONAL";
  }

  if (country === "CA" || country === "MX") return "CA_MX";
  if (TIER1_COUNTRIES.has(country)) return "INTL_TIER1";
  return "INTL_TIER2";
}

function estimateProductSpecs(product: Product): { weightKg: number; volumeCm3: number } {
  const lower = `${product.name} ${product.description}`.toLowerCase();
  if (lower.includes("keyboard") || lower.includes("stand") || lower.includes("lamp")) {
    return { weightKg: 1.35, volumeCm3: 5_400 };
  }
  if (lower.includes("speaker") || lower.includes("headphone") || lower.includes("bottle")) {
    return { weightKg: 0.72, volumeCm3: 3_200 };
  }
  if (lower.includes("mug")) {
    return { weightKg: 0.55, volumeCm3: 2_100 };
  }
  if (lower.includes("cable") || lower.includes("beanie") || lower.includes("notebook")) {
    return { weightKg: 0.25, volumeCm3: 900 };
  }
  const priceBasedWeight = Math.min(3.0, Math.max(0.3, Number((product.price / 90).toFixed(2))));
  return {
    weightKg: priceBasedWeight,
    volumeCm3: Math.round(priceBasedWeight * 3_100),
  };
}

export function addBusinessDays(start: Date, businessDays: number): string {
  const cursor = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate()));
  let remaining = Math.max(0, businessDays);
  while (remaining > 0) {
    cursor.setUTCDate(cursor.getUTCDate() + 1);
    const day = cursor.getUTCDay();
    if (day !== 0 && day !== 6) {
      remaining -= 1;
    }
  }
  return cursor.toISOString().slice(0, 10);
}

export class ShippingProcessor {
  private readonly products: ProductRepository;
  private readonly now: () => Date;

  constructor(products: ProductRepository, options: { now?: () => Date } = {}) {
    this.products = products;
    this.now = options.now ?? (() => new Date());
  }

  async quote(request: ShippingQuoteRequest): Promise<ShippingQuoteResponse> {
    if (!request.destination || typeof request.destination.country !== "string") {
      throw new ValidationError("destination.country is required");
    }
    if (!Array.isArray(request.items) || request.items.length === 0) {
      throw new ValidationError("At least one item is required for a shipping quote");
    }

    const zone = resolveShippingZone(request.destination);
    const rule = ZONE_RULES[zone];

    let itemCount = 0;
    let actualWeightKg = 0;
    let totalVolumeCm3 = 0;
    let computedSubtotal = 0;

    for (const item of request.items) {
      if (!Number.isInteger(item.quantity) || item.quantity < 1) {
        throw new ValidationError("Shipping quote item quantity must be a positive integer");
      }
      const product = await this.products.findById(item.productId);
      if (!product) throw new NotFoundError("Product");
      const specs = estimateProductSpecs(product);
      itemCount += item.quantity;
      actualWeightKg += specs.weightKg * item.quantity;
      totalVolumeCm3 += specs.volumeCm3 * item.quantity;
      computedSubtotal = roundCurrency(computedSubtotal + product.price * item.quantity);
    }

    // Always derive the subtotal from the quoted items; never trust a client-supplied
    // number, which would let any caller force the free-shipping threshold.
    const subtotal = computedSubtotal;

    actualWeightKg = Number(actualWeightKg.toFixed(2));
    const dimensionalWeightKg = Number((totalVolumeCm3 / DIM_DIVISOR).toFixed(2));
    const billableWeightKg = Math.max(actualWeightKg, dimensionalWeightKg);
    const parcelCount = Math.max(1, Math.ceil(billableWeightKg / MAX_PARCEL_WEIGHT_KG));
    const oversized = totalVolumeCm3 > OVERSIZE_VOLUME_CM3 || parcelCount > 1;

    const parcel: ParcelEstimate = {
      itemCount,
      actualWeightKg,
      dimensionalWeightKg,
      billableWeightKg,
      parcelCount,
      oversized,
    };

    const serviceLevels: ShippingServiceLevel[] = rule.supportsOvernight
      ? ["standard", "expedited", "overnight"]
      : ["standard", "expedited"];
    const baseDate = this.now();

    const options: ShippingRateOption[] = serviceLevels.map((level) => {
      const baseRate = rule.baseByService[level];
      const weightSurcharge = roundCurrency(billableWeightKg * rule.perKgByService[level]);
      const handlingSurcharge = oversized ? roundCurrency(4.5 * parcelCount) : 0;
      const preFuel = roundCurrency(baseRate + weightSurcharge + handlingSurcharge);
      const fuelSurcharge = roundCurrency(preFuel * rule.fuelRate);

      const freeShippingApplied =
        level === "standard" &&
        !oversized &&
        rule.freeStandardThreshold !== null &&
        subtotal >= rule.freeStandardThreshold;

      const total = freeShippingApplied ? 0 : roundCurrency(preFuel + fuelSurcharge);
      const transit = rule.transitDays[level];
      const carrier =
        level === "overnight"
          ? "Priority Air Express"
          : level === "expedited"
            ? "FastTrack Parcel"
            : zone.startsWith("US_")
              ? "Ground Direct"
              : "Global Post";

      return {
        serviceLevel: level,
        carrier,
        zone,
        baseRate,
        weightSurcharge,
        handlingSurcharge,
        fuelSurcharge: freeShippingApplied ? 0 : fuelSurcharge,
        freeShippingApplied,
        total,
        currency: "USD",
        estimatedBusinessDays: { ...transit },
        estimatedDeliveryDate: {
          earliest: addBusinessDays(baseDate, transit.min),
          latest: addBusinessDays(baseDate, transit.max),
        },
      };
    });

    return {
      zone,
      destination: {
        country: request.destination.country.trim().toUpperCase(),
        region: request.destination.region?.trim().toUpperCase() || null,
        postalCode: request.destination.postalCode?.trim() || null,
      },
      subtotal,
      parcel,
      options,
    };
  }
}
