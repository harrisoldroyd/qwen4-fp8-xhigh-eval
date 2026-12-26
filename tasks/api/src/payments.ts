import type {
  AuthorizationResult,
  AuthorizeInput,
  Currency,
  Payment,
  PaymentGateway,
  RefundInput,
  RefundResult,
} from "./types.ts";
import type { PaymentRepository } from "./repositories.ts";
import { ConflictError, NotFoundError, PaymentGatewayError, ValidationError } from "./errors.ts";
import { newId, nowIso, roundCurrency } from "./utils.ts";

interface GatewayRecord<T> {
  amount: number;
  scope: string;
  result: T;
}

export interface SimulatedGatewayOptions {
  latencyMs?: number;
  refundLatencyMs?: number;
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

export class SimulatedPaymentGateway implements PaymentGateway {
  private readonly authorizations = new Map<string, GatewayRecord<AuthorizationResult>>();
  private readonly refundsByIdempotencyKey = new Map<string, GatewayRecord<RefundResult>>();
  private readonly latencyMs: number;
  private readonly refundLatencyMs: number;
  readonly refunds: RefundResult[] = [];

  constructor(options: SimulatedGatewayOptions = {}) {
    this.latencyMs = options.latencyMs ?? 5;
    this.refundLatencyMs = options.refundLatencyMs ?? 5;
  }

  async authorize(input: AuthorizeInput): Promise<AuthorizationResult> {
    if (input.amount <= 0) {
      throw new PaymentGatewayError("Authorization amount must be greater than zero");
    }
    const amount = roundCurrency(input.amount);
    const existing = this.authorizations.get(input.idempotencyKey);
    if (existing) {
      if (existing.amount !== amount || existing.scope !== input.userId) {
        throw new ConflictError(
          "PAYMENT_IDEMPOTENCY_CONFLICT",
          "The idempotency key was already used for another authorization",
        );
      }
      return structuredClone(existing.result);
    }

    await delay(this.latencyMs);
    const result: AuthorizationResult = {
      providerReference: newId("auth"),
      authorizedAt: nowIso(),
    };
    this.authorizations.set(input.idempotencyKey, {
      amount,
      scope: input.userId,
      result,
    });
    return structuredClone(result);
  }

  async refund(input: RefundInput): Promise<RefundResult> {
    if (input.amount <= 0) {
      throw new PaymentGatewayError("Refund amount must be greater than zero");
    }
    const amount = roundCurrency(input.amount);
    const existing = this.refundsByIdempotencyKey.get(input.idempotencyKey);
    if (existing) {
      if (existing.amount !== amount || existing.scope !== input.orderId) {
        throw new ConflictError(
          "REFUND_IDEMPOTENCY_CONFLICT",
          "The idempotency key was already used for another refund",
        );
      }
      return structuredClone(existing.result);
    }

    await delay(this.refundLatencyMs);
    const result: RefundResult = {
      providerReference: newId("rfd"),
      refundedAt: nowIso(),
    };
    this.refundsByIdempotencyKey.set(input.idempotencyKey, {
      amount,
      scope: input.orderId,
      result,
    });
    this.refunds.push(structuredClone(result));
    return structuredClone(result);
  }
}

export interface AuthorizeOutcome {
  payment: Payment;
  replayed: boolean;
}

export class PaymentService {
  private readonly payments: PaymentRepository;
  private readonly gateway: PaymentGateway;

  constructor(payments: PaymentRepository, gateway: PaymentGateway) {
    this.payments = payments;
    this.gateway = gateway;
  }

  async authorize(input: AuthorizeInput): Promise<AuthorizeOutcome> {
    if (input.amount <= 0) throw new ValidationError("Payment amount must be greater than zero");
    const existing = await this.payments.findByIdempotencyKey(input.idempotencyKey);
    if (existing) {
      // Only replay when the key was used by the same user for the same amount; otherwise the
      // key is being reused across users or amounts and must not link this request to another
      // payment. (orderId is freshly generated per checkout attempt, so it is not part of the
      // idempotency scope.)
      if (existing.userId === input.userId && existing.amount === roundCurrency(input.amount)) {
        return { payment: existing, replayed: true };
      }
      throw new ConflictError(
        "PAYMENT_IDEMPOTENCY_CONFLICT",
        "The idempotency key was already used for another authorization",
      );
    }

    const authorization = await this.gateway.authorize(input);
    const timestamp = nowIso();
    const payment: Payment = {
      id: newId("pay"),
      userId: input.userId,
      orderId: input.orderId,
      amount: roundCurrency(input.amount),
      currency: input.currency,
      status: "authorized",
      providerReference: authorization.providerReference,
      idempotencyKey: input.idempotencyKey,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    await this.payments.create(payment);
    return { payment, replayed: false };
  }

  async retryPayment(orderId: string, userId: string, amount: number): Promise<Payment> {
    if (typeof amount !== "number" || !Number.isFinite(amount) || amount <= 0) {
      throw new ValidationError("Retry amount must be greater than zero");
    }
    const previous = await this.payments.latestForOrder(orderId);
    if (!previous) throw new NotFoundError("Payment");
    if (previous.userId !== userId) throw new NotFoundError("Payment");

    const idempotencyKey = previous.idempotencyKey;
    const authorization = await this.gateway.authorize({
      userId,
      orderId,
      amount: roundCurrency(amount),
      currency: previous.currency as Currency,
      idempotencyKey,
    });

    const timestamp = nowIso();
    const payment: Payment = {
      id: newId("pay"),
      userId,
      orderId,
      amount: roundCurrency(amount),
      currency: previous.currency,
      status: "authorized",
      providerReference: authorization.providerReference,
      idempotencyKey,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    await this.payments.create(payment);
    return payment;
  }

  async getPayment(id: string, userId: string): Promise<Payment> {
    const payment = await this.payments.findById(id);
    if (!payment || payment.userId !== userId) throw new NotFoundError("Payment");
    return payment;
  }

  async listForOrder(orderId: string): Promise<Payment[]> {
    return this.payments.listByOrder(orderId);
  }

  async getOrderPayment(orderId: string, paymentId?: string): Promise<Payment | null> {
    const orderPayments = await this.payments.listByOrder(orderId);
    if (!paymentId) return orderPayments[0] ?? null;
    return orderPayments.find((payment) => payment.id === paymentId) ?? null;
  }

  async updateStatus(payment: Payment, status: Payment["status"]): Promise<Payment> {
    payment.status = status;
    payment.updatedAt = nowIso();
    return this.payments.save(payment);
  }
}
