import type { TelemetryCategory, TelemetryEvent } from './eventCollector';
import type { MetricSummary } from './perfMetrics';
import type { FunnelStage, SessionSnapshot } from './sessionTracker';

export interface TopProductMetric {
  productId: string;
  views: number;
}

export interface FunnelConversionSummary {
  reachedCount: number;
  totalStages: number;
  completionRatio: number;
  furthestStage: FunnelStage | null;
}

export interface TelemetryDigest {
  eventCount: number;
  categoryBreakdown: { category: TelemetryCategory; count: number; sharePct: number }[];
  topProducts: TopProductMetric[];
  funnel: FunnelConversionSummary;
  slowOperations: MetricSummary[];
  routeTransitions: number;
  filterInteractions: number;
}

const STAGE_ORDER: FunnelStage[] = ['browse', 'product', 'cart', 'checkout', 'order'];

export function summarizeFunnel(session: SessionSnapshot): FunnelConversionSummary {
  const reachedSet = new Set(session.reachedStages);
  let furthestStage: FunnelStage | null = null;
  for (const stage of STAGE_ORDER) {
    if (reachedSet.has(stage)) {
      furthestStage = stage;
    }
  }
  const reachedCount = reachedSet.size;
  return {
    reachedCount,
    totalStages: STAGE_ORDER.length,
    completionRatio: Math.round((reachedCount / STAGE_ORDER.length) * 100) / 100,
    furthestStage,
  };
}

export function extractTopViewedProducts(
  events: TelemetryEvent[],
  limit = 5,
): TopProductMetric[] {
  const counts = new Map<string, number>();
  for (const event of events) {
    let productId: string | null = null;
    if (event.name === 'route.viewed' && typeof event.payload.pathname === 'string') {
      if (event.payload.pathname.startsWith('/product/')) {
        productId = event.payload.pathname.slice('/product/'.length).split('/')[0] || null;
      }
    } else if (typeof event.payload.productId === 'string' && event.payload.productId.trim()) {
      productId = event.payload.productId.trim();
    }
    if (productId) {
      counts.set(productId, (counts.get(productId) ?? 0) + 1);
    }
  }
  return Array.from(counts.entries())
    .map(([productId, views]) => ({ productId, views }))
    .sort((a, b) => b.views - a.views || a.productId.localeCompare(b.productId))
    .slice(0, limit);
}

export function buildCategoryBreakdown(
  events: TelemetryEvent[],
): { category: TelemetryCategory; count: number; sharePct: number }[] {
  const counts = new Map<TelemetryCategory, number>();
  for (const event of events) {
    counts.set(event.category, (counts.get(event.category) ?? 0) + 1);
  }
  const total = events.length;
  return Array.from(counts.entries())
    .map(([category, count]) => ({
      category,
      count,
      sharePct: total > 0 ? Math.round((count / total) * 1000) / 10 : 0,
    }))
    .sort((a, b) => b.count - a.count || a.category.localeCompare(b.category));
}

export function buildTelemetryDigest(
  events: TelemetryEvent[],
  session: SessionSnapshot,
  metrics: MetricSummary[],
): TelemetryDigest {
  const slowOperations = metrics.filter((metric) => metric.health !== 'good');
  const routeTransitions = events.filter((event) => event.category === 'navigation').length;
  const filterInteractions = events.filter(
    (event) => event.category === 'catalogue' && event.name.startsWith('filter.'),
  ).length;

  return {
    eventCount: events.length,
    categoryBreakdown: buildCategoryBreakdown(events),
    topProducts: extractTopViewedProducts(events),
    funnel: summarizeFunnel(session),
    slowOperations,
    routeTransitions,
    filterInteractions,
  };
}

export function formatDigestReport(digest: TelemetryDigest): string {
  const lines: string[] = [
    `Events captured: ${digest.eventCount}`,
    `Route transitions: ${digest.routeTransitions}`,
    `Filter interactions: ${digest.filterInteractions}`,
    `Funnel progress: ${digest.funnel.reachedCount}/${digest.funnel.totalStages}` +
      (digest.funnel.furthestStage ? ` (furthest: ${digest.funnel.furthestStage})` : ''),
  ];
  if (digest.slowOperations.length > 0) {
    lines.push(
      `Slow operations: ${digest.slowOperations.map((op) => `${op.name} (${op.p95Ms}ms)`).join(', ')}`,
    );
  }
  return lines.join('\n');
}
