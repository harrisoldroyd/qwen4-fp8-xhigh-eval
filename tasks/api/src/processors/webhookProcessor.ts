import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { DomainEvent, DomainEventBus, DomainEventType } from "../collectors/eventBus.ts";
import { NotFoundError, ValidationError } from "../errors.ts";
import { newId, nowIso } from "../utils.ts";

export interface WebhookSubscription {
  id: string;
  url: string;
  events: Array<DomainEventType | "*">;
  secret: string;
  active: boolean;
  maxAttempts: number;
  createdAt: string;
}

export type WebhookDeliveryStatus = "pending" | "retrying" | "delivered" | "dead_letter";

export interface WebhookAttempt {
  attemptNumber: number;
  attemptedAt: string;
  statusCode: number | null;
  durationMs: number;
  ok: boolean;
  error: string | null;
}

export interface WebhookDelivery {
  id: string;
  subscriptionId: string;
  url: string;
  eventId: string;
  eventType: DomainEventType;
  payloadJson: string;
  signatureHeader: string;
  timestampSec: number;
  status: WebhookDeliveryStatus;
  attemptCount: number;
  maxAttempts: number;
  nextAttemptAt: string;
  createdAt: string;
  deliveredAt: string | null;
  attempts: WebhookAttempt[];
}

export interface WebhookTransportResult {
  ok: boolean;
  statusCode: number | null;
  error?: string;
}

export type WebhookTransport = (request: {
  url: string;
  headers: Record<string, string>;
  body: string;
}) => Promise<WebhookTransportResult>;

export interface SignatureVerificationResult {
  valid: boolean;
  reason?: string;
  timestampSec?: number;
}

export interface WebhookSummary {
  subscriptions: Array<Omit<WebhookSubscription, "secret"> & { secretPreview: string }>;
  queue: {
    total: number;
    pending: number;
    retrying: number;
    delivered: number;
    deadLetter: number;
  };
  recentDeliveries: WebhookDelivery[];
}

const DEFAULT_TOLERANCE_SECONDS = 300;
const BASE_BACKOFF_MS = 2_000;
const MAX_BACKOFF_MS = 300_000;

export function signWebhookPayload(secret: string, timestampSec: number, rawBody: string): string {
  const signedPayload = `${timestampSec}.${rawBody}`;
  const digest = createHmac("sha256", secret).update(signedPayload, "utf8").digest("hex");
  return `t=${timestampSec},v1=${digest}`;
}

export function verifyWebhookSignature(
  secret: string,
  signatureHeader: string,
  rawBody: string,
  options: { nowSec?: number; toleranceSec?: number } = {},
): SignatureVerificationResult {
  if (!secret || !signatureHeader) {
    return { valid: false, reason: "Missing secret or signature header" };
  }

  const parts = signatureHeader.split(",").map((part) => part.trim());
  let timestampRaw: string | undefined;
  const signatures: string[] = [];
  for (const part of parts) {
    const eqIndex = part.indexOf("=");
    if (eqIndex <= 0) continue;
    const key = part.slice(0, eqIndex).trim();
    const value = part.slice(eqIndex + 1).trim();
    if (key === "t") timestampRaw = value;
    else if (key === "v1" && /^[a-f0-9]{64}$/i.test(value)) signatures.push(value.toLowerCase());
  }

  if (!timestampRaw || !/^\d+$/.test(timestampRaw) || signatures.length === 0) {
    return { valid: false, reason: "Malformed signature header" };
  }

  const timestampSec = Number.parseInt(timestampRaw, 10);
  const nowSec = options.nowSec ?? Math.floor(Date.now() / 1000);
  const toleranceSec = options.toleranceSec ?? DEFAULT_TOLERANCE_SECONDS;
  if (Math.abs(nowSec - timestampSec) > toleranceSec) {
    return { valid: false, reason: "Signature timestamp outside tolerance window", timestampSec };
  }

  const expectedHex = createHmac("sha256", secret)
    .update(`${timestampSec}.${rawBody}`, "utf8")
    .digest("hex");
  const expectedBuf = Buffer.from(expectedHex, "hex");

  for (const candidate of signatures) {
    const candidateBuf = Buffer.from(candidate, "hex");
    if (candidateBuf.length === expectedBuf.length && timingSafeEqual(candidateBuf, expectedBuf)) {
      return { valid: true, timestampSec };
    }
  }

  return { valid: false, reason: "Signature digest mismatch", timestampSec };
}

function validateWebhookUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new ValidationError("Webhook url must be a valid http or https URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new ValidationError("Webhook url must use http or https");
  }
  return parsed.toString();
}

function computeBackoffMs(attemptCount: number): number {
  const exponent = Math.max(0, attemptCount - 1);
  return Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * Math.pow(2, exponent));
}

export class WebhookProcessor {
  private readonly subscriptions = new Map<string, WebhookSubscription>();
  private readonly deliveries = new Map<string, WebhookDelivery>();
  private readonly deliveryOrder: string[] = [];
  private readonly maxDeliveries: number;
  private readonly now: () => Date;
  private transport: WebhookTransport;
  private readonly inFlightDeliveries = new Set<string>();

  constructor(
    options: {
      transport?: WebhookTransport;
      now?: () => Date;
      maxDeliveries?: number;
    } = {},
  ) {
    this.now = options.now ?? (() => new Date());
    this.maxDeliveries = Math.max(50, options.maxDeliveries ?? 1_000);
    this.transport =
      options.transport ??
      (async () => ({
        ok: true,
        statusCode: 202,
      }));
  }

  setTransport(transport: WebhookTransport): void {
    this.transport = transport;
  }

  attachToBus(bus: DomainEventBus): () => void {
    return bus.subscribe("webhook-processor", "*", (event) => {
      if (event.type === "http.request") return;
      this.enqueueEvent(event);
    });
  }

  registerSubscription(input: {
    url: string;
    events: Array<DomainEventType | "*">;
    secret?: string;
    maxAttempts?: number;
    active?: boolean;
  }): WebhookSubscription {
    const url = validateWebhookUrl(input.url);
    if (!Array.isArray(input.events) || input.events.length === 0) {
      throw new ValidationError("At least one webhook event type is required");
    }
    const maxAttempts = input.maxAttempts ?? 4;
    if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 10) {
      throw new ValidationError("maxAttempts must be an integer between 1 and 10");
    }
    const secret =
      input.secret && input.secret.trim().length >= 8
        ? input.secret.trim()
        : `whsec_${randomBytes(16).toString("hex")}`;

    const subscription: WebhookSubscription = {
      id: newId("whk"),
      url,
      events: [...new Set(input.events)],
      secret,
      active: input.active ?? true,
      maxAttempts,
      createdAt: nowIso(this.now()),
    };
    this.subscriptions.set(subscription.id, subscription);
    return structuredClone(subscription);
  }

  listSubscriptions(): WebhookSubscription[] {
    return [...this.subscriptions.values()].map((sub) => structuredClone(sub));
  }

  getSubscription(id: string): WebhookSubscription | null {
    const sub = this.subscriptions.get(id);
    return sub ? structuredClone(sub) : null;
  }

  setSubscriptionActive(id: string, active: boolean): WebhookSubscription {
    const sub = this.subscriptions.get(id);
    if (!sub) throw new NotFoundError("Webhook subscription");
    sub.active = active;
    return structuredClone(sub);
  }

  enqueueEvent(event: DomainEvent): WebhookDelivery[] {
    const queued: WebhookDelivery[] = [];
    const nowDate = this.now();
    const timestampSec = Math.floor(nowDate.getTime() / 1000);
    const createdAt = nowIso(nowDate);

    for (const sub of this.subscriptions.values()) {
      if (!sub.active) continue;
      if (!sub.events.includes("*") && !sub.events.includes(event.type)) continue;

      const envelope = {
        id: event.id,
        type: event.type,
        occurredAt: event.occurredAt,
        resourceType: event.resourceType,
        resourceId: event.resourceId,
        data: event.payload,
      };
      const payloadJson = JSON.stringify(envelope);
      const signatureHeader = signWebhookPayload(sub.secret, timestampSec, payloadJson);

      const delivery: WebhookDelivery = {
        id: newId("dlv"),
        subscriptionId: sub.id,
        url: sub.url,
        eventId: event.id,
        eventType: event.type,
        payloadJson,
        signatureHeader,
        timestampSec,
        status: "pending",
        attemptCount: 0,
        maxAttempts: sub.maxAttempts,
        nextAttemptAt: createdAt,
        createdAt,
        deliveredAt: null,
        attempts: [],
      };

      this.deliveries.set(delivery.id, delivery);
      this.deliveryOrder.push(delivery.id);
      if (this.deliveryOrder.length > this.maxDeliveries) {
        const evictedId = this.deliveryOrder.shift();
        if (evictedId) this.deliveries.delete(evictedId);
      }
      queued.push(structuredClone(delivery));
    }

    return queued;
  }

  async dispatchPending(options: { forceDue?: boolean } = {}): Promise<{
    processed: number;
    delivered: number;
    retrying: number;
    deadLettered: number;
  }> {
    const nowMs = this.now().getTime();
    let processed = 0;
    let delivered = 0;
    let retrying = 0;
    let deadLettered = 0;

    for (const deliveryId of this.deliveryOrder) {
      const delivery = this.deliveries.get(deliveryId);
      if (!delivery) continue;
      if (delivery.status !== "pending" && delivery.status !== "retrying") continue;
      if (!options.forceDue && Date.parse(delivery.nextAttemptAt) > nowMs) continue;
      // Skip deliveries already being attempted by a concurrent dispatch.
      if (this.inFlightDeliveries.has(delivery.id)) continue;
      this.inFlightDeliveries.add(delivery.id);

      processed += 1;
      try {
        const outcome = await this.attemptDelivery(delivery);
        if (outcome.status === "delivered") delivered += 1;
        else if (outcome.status === "retrying") retrying += 1;
        else if (outcome.status === "dead_letter") deadLettered += 1;
      } finally {
        this.inFlightDeliveries.delete(delivery.id);
      }
    }

    return { processed, delivered, retrying, deadLettered };
  }

  async replayDelivery(deliveryId: string): Promise<WebhookDelivery> {
    const delivery = this.deliveries.get(deliveryId);
    if (!delivery) throw new NotFoundError("Webhook delivery");
    const sub = this.subscriptions.get(delivery.subscriptionId);
    if (!sub) throw new NotFoundError("Webhook subscription");

    const nowDate = this.now();
    const timestampSec = Math.floor(nowDate.getTime() / 1000);
    delivery.timestampSec = timestampSec;
    delivery.signatureHeader = signWebhookPayload(sub.secret, timestampSec, delivery.payloadJson);
    delivery.status = "pending";
    delivery.nextAttemptAt = nowIso(nowDate);
    if (delivery.attemptCount >= delivery.maxAttempts) {
      delivery.maxAttempts = delivery.attemptCount + 1;
    }

    await this.attemptDelivery(delivery);
    return structuredClone(delivery);
  }

  getDelivery(deliveryId: string): WebhookDelivery | null {
    const delivery = this.deliveries.get(deliveryId);
    return delivery ? structuredClone(delivery) : null;
  }

  listDeliveries(options: { status?: WebhookDeliveryStatus; limit?: number } = {}): WebhookDelivery[] {
    const limit = Math.max(1, Math.min(200, options.limit ?? 50));
    const items: WebhookDelivery[] = [];
    for (let index = this.deliveryOrder.length - 1; index >= 0; index -= 1) {
      const delivery = this.deliveries.get(this.deliveryOrder[index]);
      if (!delivery) continue;
      if (options.status && delivery.status !== options.status) continue;
      items.push(structuredClone(delivery));
      if (items.length >= limit) break;
    }
    return items;
  }

  summary(): WebhookSummary {
    let pending = 0;
    let retrying = 0;
    let delivered = 0;
    let deadLetter = 0;

    for (const delivery of this.deliveries.values()) {
      if (delivery.status === "pending") pending += 1;
      else if (delivery.status === "retrying") retrying += 1;
      else if (delivery.status === "delivered") delivered += 1;
      else if (delivery.status === "dead_letter") deadLetter += 1;
    }

    const subscriptions = [...this.subscriptions.values()].map((sub) => {
      const { secret, ...rest } = sub;
      const preview = secret.length > 10 ? `${secret.slice(0, 8)}...${secret.slice(-2)}` : "***";
      return { ...structuredClone(rest), secretPreview: preview };
    });

    return {
      subscriptions,
      queue: {
        total: this.deliveries.size,
        pending,
        retrying,
        delivered,
        deadLetter,
      },
      recentDeliveries: this.listDeliveries({ limit: 25 }),
    };
  }

  private async attemptDelivery(delivery: WebhookDelivery): Promise<WebhookDelivery> {
    const startedMs = Date.now();
    const attemptNumber = delivery.attemptCount + 1;
    delivery.attemptCount = attemptNumber;

    // Sign with the dispatch-time timestamp so receivers can validate within their
    // tolerance window regardless of how long the delivery waited in the queue.
    const sub = this.subscriptions.get(delivery.subscriptionId);
    if (sub) {
      const timestampSec = Math.floor(this.now().getTime() / 1000);
      delivery.timestampSec = timestampSec;
      delivery.signatureHeader = signWebhookPayload(sub.secret, timestampSec, delivery.payloadJson);
    }

    let result: WebhookTransportResult;
    try {
      result = await this.transport({
        url: delivery.url,
        headers: {
          "content-type": "application/json",
          "x-webhook-id": delivery.id,
          "x-webhook-event": delivery.eventType,
          "x-webhook-signature": delivery.signatureHeader,
        },
        body: delivery.payloadJson,
      });
    } catch (error) {
      result = {
        ok: false,
        statusCode: null,
        error: error instanceof Error ? error.message : String(error),
      };
    }

    const nowDate = this.now();
    const attempt: WebhookAttempt = {
      attemptNumber,
      attemptedAt: nowIso(nowDate),
      statusCode: result.statusCode,
      durationMs: Math.max(0, Date.now() - startedMs),
      ok: result.ok,
      error: result.ok ? null : result.error ?? `HTTP ${result.statusCode ?? "network_error"}`,
    };
    delivery.attempts.push(attempt);

    if (result.ok) {
      delivery.status = "delivered";
      delivery.deliveredAt = attempt.attemptedAt;
    } else if (attemptNumber >= delivery.maxAttempts) {
      delivery.status = "dead_letter";
    } else {
      delivery.status = "retrying";
      const backoff = computeBackoffMs(attemptNumber);
      delivery.nextAttemptAt = new Date(nowDate.getTime() + backoff).toISOString();
    }

    return delivery;
  }
}
