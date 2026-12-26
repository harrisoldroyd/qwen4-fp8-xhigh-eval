import { createHash } from "node:crypto";
import type { DomainEvent, DomainEventBus } from "./eventBus.ts";
import { newId, nowIso } from "../utils.ts";

export type AuditSeverity = "info" | "warn" | "security";

export interface AuditEntry {
  id: string;
  sequence: number;
  timestamp: string;
  actor: string;
  action: string;
  resourceType: string;
  resourceId: string;
  severity: AuditSeverity;
  metadata: Record<string, unknown>;
  previousHash: string;
  entryHash: string;
}

export interface AuditQuery {
  actor?: string;
  action?: string;
  resourceType?: string;
  resourceId?: string;
  severity?: AuditSeverity;
  since?: string;
  until?: string;
  page?: number;
  limit?: number;
}

export interface AuditQueryResult {
  items: AuditEntry[];
  total: number;
  page: number;
  limit: number;
  pages: number;
  chainValid: boolean;
}

export interface AuditChainVerification {
  valid: boolean;
  checkedEntries: number;
  brokenAtSequence: number | null;
  headHash: string;
}

const GENESIS_HASH = "0".repeat(64);

function canonicalizeValue(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeValue(item)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>).sort(([left], [right]) =>
    left.localeCompare(right),
  );
  const body = entries
    .map(([key, val]) => `${JSON.stringify(key)}:${canonicalizeValue(val)}`)
    .join(",");
  return `{${body}}`;
}

function computeEntryHash(entry: Omit<AuditEntry, "entryHash">): string {
  const preimage = [
    entry.sequence.toString(10),
    entry.timestamp,
    entry.actor,
    entry.action,
    entry.resourceType,
    entry.resourceId,
    entry.severity,
    canonicalizeValue(entry.metadata),
    entry.previousHash,
  ].join("|");
  return createHash("sha256").update(preimage).digest("hex");
}

function inferSeverity(action: string): AuditSeverity {
  if (
    action.startsWith("admin.") ||
    action === "order.cancelled" ||
    action === "refund.created" ||
    action === "discount.created"
  ) {
    return "warn";
  }
  if (action.startsWith("auth.") || action.includes("unauthorized")) {
    return "security";
  }
  return "info";
}

export class AuditLogCollector {
  private readonly entries: AuditEntry[] = [];
  private readonly maxEntries: number;
  private readonly now: () => Date;
  private sequence = 0;
  private tailHash = GENESIS_HASH;
  private truncatedAnchorHash = GENESIS_HASH;

  constructor(options: { maxEntries?: number; now?: () => Date } = {}) {
    this.maxEntries = Math.max(10, options.maxEntries ?? 2_000);
    this.now = options.now ?? (() => new Date());
  }

  attachToBus(bus: DomainEventBus): () => void {
    return bus.subscribe("audit-log", "*", (event) => {
      if (event.type === "http.request") return;
      this.recordFromEvent(event);
    });
  }

  record(input: {
    actor: string;
    action: string;
    resourceType: string;
    resourceId: string;
    severity?: AuditSeverity;
    metadata?: Record<string, unknown>;
    timestamp?: string;
  }): AuditEntry {
    this.sequence += 1;
    const base: Omit<AuditEntry, "entryHash"> = {
      id: newId("aud"),
      sequence: this.sequence,
      timestamp: input.timestamp ?? nowIso(this.now()),
      actor: input.actor,
      action: input.action,
      resourceType: input.resourceType,
      resourceId: input.resourceId,
      severity: input.severity ?? inferSeverity(input.action),
      metadata: structuredClone(input.metadata ?? {}),
      previousHash: this.tailHash,
    };
    const entryHash = computeEntryHash(base);
    const entry: AuditEntry = { ...base, entryHash };
    this.tailHash = entryHash;
    this.entries.push(entry);

    if (this.entries.length > this.maxEntries) {
      const evicted = this.entries.shift();
      if (evicted) {
        this.truncatedAnchorHash = evicted.entryHash;
      }
    }

    return structuredClone(entry);
  }

  recordFromEvent(event: DomainEvent): AuditEntry {
    return this.record({
      actor: event.actor,
      action: event.type,
      resourceType: event.resourceType,
      resourceId: event.resourceId,
      metadata: event.payload,
      timestamp: event.occurredAt,
    });
  }

  query(filters: AuditQuery = {}): AuditQueryResult {
    const page = Math.max(1, filters.page ?? 1);
    const limit = Math.min(200, Math.max(1, filters.limit ?? 50));
    const sinceMs = filters.since ? Date.parse(filters.since) : Number.NaN;
    const untilMs = filters.until ? Date.parse(filters.until) : Number.NaN;

    let matched = this.entries.slice();
    if (filters.actor) {
      matched = matched.filter((entry) => entry.actor === filters.actor);
    }
    if (filters.action) {
      matched = matched.filter((entry) => entry.action === filters.action);
    }
    if (filters.resourceType) {
      matched = matched.filter((entry) => entry.resourceType === filters.resourceType);
    }
    if (filters.resourceId) {
      matched = matched.filter((entry) => entry.resourceId === filters.resourceId);
    }
    if (filters.severity) {
      matched = matched.filter((entry) => entry.severity === filters.severity);
    }
    if (!Number.isNaN(sinceMs)) {
      matched = matched.filter((entry) => Date.parse(entry.timestamp) >= sinceMs);
    }
    if (!Number.isNaN(untilMs)) {
      matched = matched.filter((entry) => Date.parse(entry.timestamp) <= untilMs);
    }

    matched.reverse();
    const total = matched.length;
    const offset = (page - 1) * limit;
    const paged = matched.slice(offset, offset + limit).map((entry) => structuredClone(entry));
    const verification = this.verifyChain();

    return {
      items: paged,
      total,
      page,
      limit,
      pages: Math.max(1, Math.ceil(total / limit)),
      chainValid: verification.valid,
    };
  }

  verifyChain(): AuditChainVerification {
    let expectedPrevious = this.truncatedAnchorHash;
    for (const entry of this.entries) {
      if (entry.previousHash !== expectedPrevious) {
        return {
          valid: false,
          checkedEntries: this.entries.length,
          brokenAtSequence: entry.sequence,
          headHash: this.tailHash,
        };
      }
      const { entryHash, ...rest } = entry;
      const recomputed = computeEntryHash(rest);
      if (recomputed !== entryHash) {
        return {
          valid: false,
          checkedEntries: this.entries.length,
          brokenAtSequence: entry.sequence,
          headHash: this.tailHash,
        };
      }
      expectedPrevious = entryHash;
    }

    return {
      valid: true,
      checkedEntries: this.entries.length,
      brokenAtSequence: null,
      headHash: this.tailHash,
    };
  }

  summarizeByAction(): Record<string, number> {
    const counts: Record<string, number> = {};
    for (const entry of this.entries) {
      counts[entry.action] = (counts[entry.action] ?? 0) + 1;
    }
    return counts;
  }

  size(): number {
    return this.entries.length;
  }
}
