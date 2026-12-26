export type HealthStatus = 'good' | 'degraded' | 'slow';

export interface MetricSummary {
  name: string;
  count: number;
  minMs: number;
  maxMs: number;
  avgMs: number;
  p50Ms: number;
  p95Ms: number;
  budgetMs: number;
  health: HealthStatus;
}

const DEFAULT_BUDGETS_MS: Record<string, number> = {
  'catalogue.fetch': 150,
  'product.fetch': 120,
  'cart.mutate': 150,
  'checkout.submit': 300,
  'wishlist.move': 200,
  'quote.estimate': 100,
};

const MAX_SAMPLES_PER_METRIC = 100;

export function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) {
    return 0;
  }
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index];
}

export function evaluateHealth(p95Ms: number, budgetMs: number): HealthStatus {
  if (p95Ms <= budgetMs) {
    return 'good';
  }
  if (p95Ms <= budgetMs * 1.75) {
    return 'degraded';
  }
  return 'slow';
}

export class PerfMetricsStore {
  private samples = new Map<string, number[]>();
  private budgets = new Map<string, number>(Object.entries(DEFAULT_BUDGETS_MS));
  private listeners = new Set<() => void>();

  recordDuration(name: string, durationMs: number): void {
    const safeDuration = Number.isFinite(durationMs) ? Math.max(0, Math.round(durationMs * 10) / 10) : 0;
    const list = this.samples.get(name) ?? [];
    list.push(safeDuration);
    if (list.length > MAX_SAMPLES_PER_METRIC) {
      list.splice(0, list.length - MAX_SAMPLES_PER_METRIC);
    }
    this.samples.set(name, list);
    this.notify();
  }

  measureSync<T>(name: string, task: () => T): T {
    const start = typeof performance !== 'undefined' ? performance.now() : Date.now();
    try {
      return task();
    } finally {
      const end = typeof performance !== 'undefined' ? performance.now() : Date.now();
      this.recordDuration(name, end - start);
    }
  }

  async measureAsync<T>(name: string, task: () => Promise<T>): Promise<T> {
    const start = typeof performance !== 'undefined' ? performance.now() : Date.now();
    try {
      return await task();
    } finally {
      const end = typeof performance !== 'undefined' ? performance.now() : Date.now();
      this.recordDuration(name, end - start);
    }
  }

  setBudget(name: string, budgetMs: number): void {
    if (Number.isFinite(budgetMs) && budgetMs > 0) {
      this.budgets.set(name, budgetMs);
      this.notify();
    }
  }

  getSummary(name: string): MetricSummary | null {
    const raw = this.samples.get(name);
    if (!raw || raw.length === 0) {
      return null;
    }
    const sorted = [...raw].sort((a, b) => a - b);
    const total = sorted.reduce((sum, value) => sum + value, 0);
    const avgMs = Math.round((total / sorted.length) * 10) / 10;
    const p50Ms = percentile(sorted, 50);
    const p95Ms = percentile(sorted, 95);
    const budgetMs = this.budgets.get(name) ?? 200;

    return {
      name,
      count: sorted.length,
      minMs: sorted[0],
      maxMs: sorted[sorted.length - 1],
      avgMs,
      p50Ms,
      p95Ms,
      budgetMs,
      health: evaluateHealth(p95Ms, budgetMs),
    };
  }

  listSummaries(): MetricSummary[] {
    const results: MetricSummary[] = [];
    for (const name of this.samples.keys()) {
      const summary = this.getSummary(name);
      if (summary) {
        results.push(summary);
      }
    }
    return results.sort((a, b) => a.name.localeCompare(b.name));
  }

  clear(): void {
    this.samples.clear();
    this.notify();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }
}

export const perfMetrics = new PerfMetricsStore();
