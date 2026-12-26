import { newId, nowIso } from "../utils.ts";

export type DomainEventType =
  | "http.request"
  | "user.created"
  | "category.created"
  | "product.created"
  | "product.updated"
  | "inventory.reserved"
  | "inventory.committed"
  | "inventory.released"
  | "inventory.expired"
  | "discount.created"
  | "discount.consumed"
  | "order.created"
  | "order.cancelled"
  | "order.fulfilled"
  | "payment.authorized"
  | "payment.retried"
  | "refund.created"
  | "snapshot.captured";

export interface DomainEvent<T = Record<string, unknown>> {
  id: string;
  type: DomainEventType;
  occurredAt: string;
  actor: string;
  resourceType: string;
  resourceId: string;
  payload: T;
}

export type DomainEventHandler = (event: DomainEvent) => void | Promise<void>;

export interface SubscriberRegistration {
  id: string;
  name: string;
  pattern: DomainEventType | "*";
  invocations: number;
  failures: number;
  lastError: string | null;
  lastInvokedAt: string | null;
}

interface InternalSubscriber extends SubscriberRegistration {
  handler: DomainEventHandler;
}

export interface DeadLetterEntry {
  id: string;
  eventId: string;
  eventType: DomainEventType;
  subscriberName: string;
  error: string;
  recordedAt: string;
}

export interface EventBusStats {
  publishedTotal: number;
  bufferedCount: number;
  deadLetterCount: number;
  subscribers: SubscriberRegistration[];
  countsByType: Record<string, number>;
}

export class DomainEventBus {
  private readonly subscribers: InternalSubscriber[] = [];
  private readonly buffer: DomainEvent[] = [];
  private readonly deadLetters: DeadLetterEntry[] = [];
  private readonly countsByType = new Map<string, number>();
  private readonly maxBufferSize: number;
  private readonly maxDeadLetters: number;
  private readonly now: () => Date;
  private publishedTotal = 0;

  constructor(options: { maxBufferSize?: number; maxDeadLetters?: number; now?: () => Date } = {}) {
    this.maxBufferSize = options.maxBufferSize ?? 1_000;
    this.maxDeadLetters = options.maxDeadLetters ?? 200;
    this.now = options.now ?? (() => new Date());
  }

  subscribe(
    name: string,
    pattern: DomainEventType | "*",
    handler: DomainEventHandler,
  ): () => void {
    const entry: InternalSubscriber = {
      id: newId("sub"),
      name,
      pattern,
      handler,
      invocations: 0,
      failures: 0,
      lastError: null,
      lastInvokedAt: null,
    };
    this.subscribers.push(entry);
    return () => {
      const index = this.subscribers.findIndex((candidate) => candidate.id === entry.id);
      if (index >= 0) this.subscribers.splice(index, 1);
    };
  }

  publish<T extends Record<string, unknown>>(
    type: DomainEventType,
    input: {
      actor: string;
      resourceType: string;
      resourceId: string;
      payload: T;
    },
  ): DomainEvent<T> {
    const event: DomainEvent<T> = {
      id: newId("evt"),
      type,
      occurredAt: nowIso(this.now()),
      actor: input.actor,
      resourceType: input.resourceType,
      resourceId: input.resourceId,
      payload: structuredClone(input.payload),
    };

    this.publishedTotal += 1;
    this.countsByType.set(type, (this.countsByType.get(type) ?? 0) + 1);

    this.buffer.push(event);
    if (this.buffer.length > this.maxBufferSize) {
      this.buffer.shift();
    }

    for (const subscriber of this.subscribers) {
      if (subscriber.pattern !== "*" && subscriber.pattern !== type) continue;
      subscriber.invocations += 1;
      subscriber.lastInvokedAt = event.occurredAt;
      try {
        const result = subscriber.handler(event);
        if (result && typeof (result as Promise<void>).then === "function") {
          void (result as Promise<void>).catch((error: unknown) => {
            this.recordFailure(subscriber, event, error);
          });
        }
      } catch (error) {
        this.recordFailure(subscriber, event, error);
      }
    }

    return event;
  }

  recentEvents(options: { type?: DomainEventType; limit?: number } = {}): DomainEvent[] {
    const limit = Math.max(1, Math.min(500, options.limit ?? 50));
    const filtered = options.type
      ? this.buffer.filter((event) => event.type === options.type)
      : this.buffer;
    return filtered.slice(-limit).reverse().map((event) => structuredClone(event));
  }

  getDeadLetters(limit = 50): DeadLetterEntry[] {
    const clamped = Math.max(1, Math.min(this.maxDeadLetters, limit));
    return this.deadLetters.slice(-clamped).reverse().map((entry) => structuredClone(entry));
  }

  getStats(): EventBusStats {
    const counts: Record<string, number> = {};
    for (const [key, value] of this.countsByType.entries()) {
      counts[key] = value;
    }
    return {
      publishedTotal: this.publishedTotal,
      bufferedCount: this.buffer.length,
      deadLetterCount: this.deadLetters.length,
      subscribers: this.subscribers.map((subscriber) => ({
        id: subscriber.id,
        name: subscriber.name,
        pattern: subscriber.pattern,
        invocations: subscriber.invocations,
        failures: subscriber.failures,
        lastError: subscriber.lastError,
        lastInvokedAt: subscriber.lastInvokedAt,
      })),
      countsByType: counts,
    };
  }

  clear(): void {
    this.buffer.length = 0;
    this.deadLetters.length = 0;
    this.countsByType.clear();
    this.publishedTotal = 0;
  }

  private recordFailure(subscriber: InternalSubscriber, event: DomainEvent, error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    subscriber.failures += 1;
    subscriber.lastError = message;
    this.deadLetters.push({
      id: newId("dlq"),
      eventId: event.id,
      eventType: event.type,
      subscriberName: subscriber.name,
      error: message,
      recordedAt: nowIso(this.now()),
    });
    if (this.deadLetters.length > this.maxDeadLetters) {
      this.deadLetters.shift();
    }
  }
}
