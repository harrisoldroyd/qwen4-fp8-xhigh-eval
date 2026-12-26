export type TelemetryCategory =
  | 'navigation'
  | 'catalogue'
  | 'cart'
  | 'checkout'
  | 'wishlist'
  | 'compare'
  | 'promo'
  | 'system';

export interface TelemetryEvent {
  id: string;
  timestamp: string;
  epochMs: number;
  category: TelemetryCategory;
  name: string;
  route: string;
  payload: Record<string, string | number | boolean | null>;
}

export interface TelemetryStats {
  totalRecorded: number;
  bufferedCount: number;
  droppedCount: number;
  flushedBatches: number;
  byCategory: Record<TelemetryCategory, number>;
}

export interface FlushBatch {
  batchId: string;
  flushedAt: string;
  eventCount: number;
  events: TelemetryEvent[];
}

export type TelemetryListener = (events: TelemetryEvent[], stats: TelemetryStats) => void;

const DEFAULT_MAX_BUFFER = 250;

const ALL_CATEGORIES: TelemetryCategory[] = [
  'navigation',
  'catalogue',
  'cart',
  'checkout',
  'wishlist',
  'compare',
  'promo',
  'system',
];

function createEmptyCategoryCounts(): Record<TelemetryCategory, number> {
  return {
    navigation: 0,
    catalogue: 0,
    cart: 0,
    checkout: 0,
    wishlist: 0,
    compare: 0,
    promo: 0,
    system: 0,
  };
}

function sanitizePayload(
  raw?: Record<string, string | number | boolean | null | undefined>,
): Record<string, string | number | boolean | null> {
  if (!raw) {
    return {};
  }
  const clean: Record<string, string | number | boolean | null> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined) {
      continue;
    }
    if (typeof value === 'string' && value.length > 240) {
      clean[key] = `${value.slice(0, 237)}...`;
    } else {
      clean[key] = value;
    }
  }
  return clean;
}

export class EventCollector {
  private readonly maxBuffer: number;
  private buffer: TelemetryEvent[] = [];
  private listeners = new Set<TelemetryListener>();
  private sequence = 0;
  private totalRecorded = 0;
  private droppedCount = 0;
  private flushedBatches = 0;
  private batchSequence = 0;
  private categoryCounts: Record<TelemetryCategory, number> = createEmptyCategoryCounts();
  private flushHistory: FlushBatch[] = [];

  constructor(maxBuffer = DEFAULT_MAX_BUFFER) {
    this.maxBuffer = Math.max(10, maxBuffer);
  }

  record(
    category: TelemetryCategory,
    name: string,
    payload?: Record<string, string | number | boolean | null | undefined>,
    route?: string,
  ): TelemetryEvent {
    const now = Date.now();
    const resolvedRoute =
      route ??
      (typeof window !== 'undefined' && window.location
        ? `${window.location.pathname}${window.location.search}`
        : '/');

    const event: TelemetryEvent = {
      id: `evt-${++this.sequence}`,
      timestamp: new Date(now).toISOString(),
      epochMs: now,
      category,
      name,
      route: resolvedRoute,
      payload: sanitizePayload(payload),
    };

    this.totalRecorded += 1;
    this.categoryCounts[category] += 1;
    this.buffer.push(event);

    if (this.buffer.length > this.maxBuffer) {
      const overflow = this.buffer.length - this.maxBuffer;
      this.buffer.splice(0, overflow);
      this.droppedCount += overflow;
    }

    this.notify();
    return event;
  }

  listEvents(filter?: {
    category?: TelemetryCategory | 'all';
    search?: string;
    limit?: number;
  }): TelemetryEvent[] {
    let items = [...this.buffer];
    if (filter?.category && filter.category !== 'all') {
      items = items.filter((event) => event.category === filter.category);
    }
    if (filter?.search && filter.search.trim().length > 0) {
      const needle = filter.search.trim().toLowerCase();
      items = items.filter((event) => {
        if (event.name.toLowerCase().includes(needle)) {
          return true;
        }
        if (event.route.toLowerCase().includes(needle)) {
          return true;
        }
        return Object.entries(event.payload).some(
          ([key, value]) =>
            key.toLowerCase().includes(needle) || String(value).toLowerCase().includes(needle),
        );
      });
    }
    items.reverse();
    if (filter?.limit && filter.limit > 0) {
      return items.slice(0, filter.limit);
    }
    return items;
  }

  flush(): FlushBatch | null {
    if (this.buffer.length === 0) {
      return null;
    }
    const batch: FlushBatch = {
      batchId: `batch-${++this.batchSequence}`,
      flushedAt: new Date().toISOString(),
      eventCount: this.buffer.length,
      events: [...this.buffer],
    };
    this.buffer = [];
    this.flushedBatches += 1;
    this.flushHistory = [batch, ...this.flushHistory].slice(0, 10);
    this.notify();
    return batch;
  }

  getFlushHistory(): FlushBatch[] {
    return [...this.flushHistory];
  }

  getStats(): TelemetryStats {
    return {
      totalRecorded: this.totalRecorded,
      bufferedCount: this.buffer.length,
      droppedCount: this.droppedCount,
      flushedBatches: this.flushedBatches,
      byCategory: { ...this.categoryCounts },
    };
  }

  exportSnapshot(): string {
    return JSON.stringify(
      {
        exportedAt: new Date().toISOString(),
        stats: this.getStats(),
        events: this.buffer,
      },
      null,
      2,
    );
  }

  clear(): void {
    this.buffer = [];
    this.totalRecorded = 0;
    this.droppedCount = 0;
    this.flushedBatches = 0;
    this.flushHistory = [];
    this.categoryCounts = createEmptyCategoryCounts();
    this.notify();
  }

  subscribe(listener: TelemetryListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(): void {
    const snapshot = [...this.buffer];
    const stats = this.getStats();
    for (const listener of this.listeners) {
      listener(snapshot, stats);
    }
  }
}

export const TELEMETRY_CATEGORIES = ALL_CATEGORIES;
export const eventCollector = new EventCollector();
