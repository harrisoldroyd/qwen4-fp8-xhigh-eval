import type { DiscountCode, DiscountKind, DiscountView } from "./types.ts";
import type { DiscountRepository } from "./repositories.ts";
import type { InMemoryStore } from "./store.ts";
import { ConflictError, NotFoundError, UnprocessableError, ValidationError } from "./errors.ts";
import { isoOrNull, normalizeCode, nowIso, roundCurrency } from "./utils.ts";

export interface CreateDiscountInput {
  code: string;
  kind: DiscountKind;
  value: number;
  minSubtotal?: number;
  expiresAt?: string | null;
  maxUses?: number | null;
  active?: boolean;
}

export class DiscountService {
  private readonly discounts: DiscountRepository;
  private readonly store: InMemoryStore;
  private readonly now: () => Date;
  private readonly groupCodes = new Map<string, string>();

  constructor(
    discounts: DiscountRepository,
    store: InMemoryStore,
    now: () => Date = () => new Date(),
  ) {
    this.discounts = discounts;
    this.store = store;
    this.now = now;
  }

  async create(input: CreateDiscountInput): Promise<DiscountCode> {
    const code = normalizeCode(input.code);
    if (!/^[A-Z0-9_-]{3,24}$/.test(code)) {
      throw new ValidationError("Discount code must be 3-24 letters, numbers, dashes or underscores");
    }
    if (input.kind !== "percentage" && input.kind !== "fixed") {
      throw new ValidationError("Discount kind must be percentage or fixed");
    }
    if (typeof input.value !== "number" || input.value <= 0) {
      throw new ValidationError("Discount value must be greater than zero");
    }
    if (input.kind === "percentage" && input.value > 100) {
      throw new ValidationError("Percentage discounts cannot exceed 100");
    }
    if ((await this.discounts.findByCode(code)) !== null) {
      throw new ConflictError("DISCOUNT_EXISTS", "That discount code already exists");
    }
    if (
      input.maxUses !== undefined &&
      input.maxUses !== null &&
      (!Number.isInteger(input.maxUses) || input.maxUses < 1)
    ) {
      throw new ValidationError("maxUses must be a positive integer");
    }
    if (
      input.minSubtotal !== undefined &&
      input.minSubtotal !== null &&
      (typeof input.minSubtotal !== "number" || !Number.isFinite(input.minSubtotal) || input.minSubtotal < 0)
    ) {
      throw new ValidationError("minSubtotal must be a non-negative number");
    }
    if (
      input.expiresAt !== undefined &&
      input.expiresAt !== null &&
      input.expiresAt !== "" &&
      (typeof input.expiresAt !== "string" || Number.isNaN(Date.parse(input.expiresAt)))
    ) {
      throw new ValidationError("expiresAt must be a valid ISO date");
    }

    const discount: DiscountCode = {
      code,
      kind: input.kind,
      value: roundCurrency(input.value),
      minSubtotal: roundCurrency(input.minSubtotal ?? 0),
      expiresAt: isoOrNull(input.expiresAt),
      maxUses: input.maxUses ?? null,
      uses: 0,
      active: input.active ?? true,
      createdAt: nowIso(),
    };
    return this.discounts.create(discount);
  }

  async validate(code: string, subtotal: number): Promise<DiscountView> {
    const discount = await this.findUsable(code, subtotal);
    return this.toView(discount);
  }

  async consume(code: string, subtotal: number, groupId?: string): Promise<DiscountCode> {
    return this.store.transaction(() => {
      const discount = this.store.discounts.get(normalizeCode(code));
      if (!discount) throw new NotFoundError("Discount code");
      this.assertUsable(discount, subtotal);
      if (discount.maxUses !== null && discount.uses >= discount.maxUses) {
        throw new UnprocessableError(
          "DISCOUNT_LIMIT_REACHED",
          "This discount code has been used up",
        );
      }
      discount.uses += 1;
      if (groupId) {
        this.groupCodes.set(groupId, discount.code);
      }
      return structuredClone(discount);
    });
  }

  commitGroupUse(groupId: string): void {
    this.groupCodes.delete(groupId);
  }

  async releaseGroupUse(groupId: string): Promise<void> {
    const code = this.groupCodes.get(groupId);
    if (!code) return;
    await this.releaseUse(code, groupId);
  }

  async releaseUse(code: string, groupId?: string): Promise<void> {
    if (groupId) {
      this.groupCodes.delete(groupId);
    }
    await this.store.transaction(() => {
      const discount = this.store.discounts.get(normalizeCode(code));
      if (!discount) return;
      discount.uses = Math.max(0, discount.uses - 1);
    });
  }

  computeAmount(discount: DiscountCode, subtotal: number): number {
    if (discount.kind === "percentage") {
      return roundCurrency((subtotal * discount.value) / 100);
    }
    return roundCurrency(Math.min(discount.value, subtotal));
  }

  private async findUsable(code: string, subtotal: number): Promise<DiscountCode> {
    const discount = await this.discounts.findByCode(normalizeCode(code));
    if (!discount) throw new NotFoundError("Discount code");
    this.assertUsable(discount, subtotal);
    return discount;
  }

  private toView(discount: DiscountCode): DiscountView {
    return {
      code: discount.code,
      kind: discount.kind,
      value: discount.value,
      minSubtotal: discount.minSubtotal,
      expiresAt: discount.expiresAt,
      remainingUses:
        discount.maxUses === null ? null : Math.max(0, discount.maxUses - discount.uses),
    };
  }

  private assertUsable(discount: DiscountCode, subtotal: number): void {
    if (!discount.active) {
      throw new UnprocessableError("DISCOUNT_INACTIVE", "This discount code is not active");
    }
    if (discount.expiresAt) {
      const expiry = Date.parse(discount.expiresAt);
      if (this.now().getTime() > expiry + 24 * 60 * 60 * 1000) {
        throw new UnprocessableError("DISCOUNT_EXPIRED", "This discount code has expired");
      }
    }
    if (subtotal < discount.minSubtotal) {
      throw new UnprocessableError(
        "DISCOUNT_MINIMUM_NOT_MET",
        "The basket does not meet the minimum for this discount",
      );
    }
    if (discount.maxUses !== null && discount.uses >= discount.maxUses) {
      throw new UnprocessableError(
        "DISCOUNT_LIMIT_REACHED",
        "This discount code has been used up",
      );
    }
  }
}
