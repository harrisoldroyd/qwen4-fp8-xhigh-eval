export type FunnelStage = 'browse' | 'product' | 'cart' | 'checkout' | 'order';

export interface RouteVisit {
  path: string;
  enteredAt: number;
  dwellMs: number;
}

export interface SessionSnapshot {
  sessionId: string;
  startedAt: number;
  pageViews: number;
  currentPath: string;
  recentProductIds: string[];
  reachedStages: FunnelStage[];
  visits: RouteVisit[];
}

const FUNNEL_ORDER: FunnelStage[] = ['browse', 'product', 'cart', 'checkout', 'order'];
const MAX_RECENT_PRODUCTS = 8;
const MAX_VISITS = 40;

export function classifyRouteStage(pathname: string): FunnelStage | null {
  if (pathname === '/' || pathname === '') {
    return 'browse';
  }
  if (pathname.startsWith('/product/')) {
    return 'product';
  }
  if (pathname.startsWith('/cart')) {
    return 'cart';
  }
  if (pathname.startsWith('/checkout')) {
    return 'checkout';
  }
  if (pathname.startsWith('/order/')) {
    return 'order';
  }
  return null;
}

export class SessionTracker {
  private sessionId: string;
  private startedAt: number;
  private pageViews = 0;
  private currentPath = '/';
  private lastEnteredAt: number;
  private recentProductIds: string[] = [];
  private reachedStages = new Set<FunnelStage>();
  private visits: RouteVisit[] = [];
  private listeners = new Set<(snapshot: SessionSnapshot) => void>();

  constructor(now = Date.now()) {
    this.startedAt = now;
    this.lastEnteredAt = now;
    this.sessionId = `nw-${now.toString(36)}`;
  }

  recordNavigation(pathname: string, now = Date.now()): void {
    if (this.visits.length > 0) {
      const last = this.visits[this.visits.length - 1];
      if (last.path === pathname) {
        return;
      }
      last.dwellMs = Math.max(0, now - this.lastEnteredAt);
    }

    this.currentPath = pathname;
    this.lastEnteredAt = now;
    this.pageViews += 1;

    this.visits.push({
      path: pathname,
      enteredAt: now,
      dwellMs: 0,
    });
    if (this.visits.length > MAX_VISITS) {
      this.visits.splice(0, this.visits.length - MAX_VISITS);
    }

    const stage = classifyRouteStage(pathname);
    if (stage) {
      this.reachedStages.add(stage);
    }

    if (pathname.startsWith('/product/')) {
      const productId = pathname.slice('/product/'.length).split('/')[0];
      if (productId) {
        this.recordProductView(productId);
      }
    }

    this.notify();
  }

  recordProductView(productId: string): void {
    const trimmed = productId.trim();
    if (!trimmed) {
      return;
    }
    this.recentProductIds = [
      trimmed,
      ...this.recentProductIds.filter((candidate) => candidate !== trimmed),
    ].slice(0, MAX_RECENT_PRODUCTS);
    this.reachedStages.add('product');
    this.notify();
  }

  getRecentProductIds(excludeId?: string): string[] {
    if (!excludeId) {
      return [...this.recentProductIds];
    }
    return this.recentProductIds.filter((id) => id !== excludeId);
  }

  getFunnelProgress(): { stage: FunnelStage; reached: boolean }[] {
    return FUNNEL_ORDER.map((stage) => ({
      stage,
      reached: this.reachedStages.has(stage),
    }));
  }

  getSnapshot(): SessionSnapshot {
    return {
      sessionId: this.sessionId,
      startedAt: this.startedAt,
      pageViews: this.pageViews,
      currentPath: this.currentPath,
      recentProductIds: [...this.recentProductIds],
      reachedStages: FUNNEL_ORDER.filter((stage) => this.reachedStages.has(stage)),
      visits: this.visits.map((visit) => ({ ...visit })),
    };
  }

  reset(now = Date.now()): void {
    this.startedAt = now;
    this.lastEnteredAt = now;
    this.sessionId = `nw-${now.toString(36)}`;
    this.pageViews = 0;
    this.currentPath = '/';
    this.recentProductIds = [];
    this.reachedStages.clear();
    this.visits = [];
    this.notify();
  }

  subscribe(listener: (snapshot: SessionSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(): void {
    const snap = this.getSnapshot();
    for (const listener of this.listeners) {
      listener(snap);
    }
  }
}

export const sessionTracker = new SessionTracker();
