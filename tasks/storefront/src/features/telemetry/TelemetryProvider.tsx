import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { useLocation } from 'react-router-dom';
import {
  eventCollector,
  type TelemetryCategory,
  type TelemetryEvent,
  type TelemetryStats,
} from './eventCollector';
import { perfMetrics, type MetricSummary } from './perfMetrics';
import { sessionTracker, type SessionSnapshot } from './sessionTracker';

export interface TelemetryContextValue {
  isPanelOpen: boolean;
  openPanel: () => void;
  closePanel: () => void;
  togglePanel: () => void;
  track: (
    category: TelemetryCategory,
    name: string,
    payload?: Record<string, string | number | boolean | null | undefined>,
  ) => void;
  flushBuffer: () => number;
  clearAll: () => void;
  events: TelemetryEvent[];
  stats: TelemetryStats;
  session: SessionSnapshot;
  metrics: MetricSummary[];
}

const NOOP_CONTEXT: TelemetryContextValue = {
  isPanelOpen: false,
  openPanel: () => {},
  closePanel: () => {},
  togglePanel: () => {},
  track: () => {},
  flushBuffer: () => 0,
  clearAll: () => {},
  events: [],
  stats: eventCollector.getStats(),
  session: sessionTracker.getSnapshot(),
  metrics: [],
};

const TelemetryContext = createContext<TelemetryContextValue>(NOOP_CONTEXT);

export function TelemetryProvider({ children }: { children: ReactNode }) {
  const location = useLocation();
  const [isPanelOpen, setIsPanelOpen] = useState(false);
  const [events, setEvents] = useState<TelemetryEvent[]>(() => eventCollector.listEvents());
  const [stats, setStats] = useState<TelemetryStats>(() => eventCollector.getStats());
  const [session, setSession] = useState<SessionSnapshot>(() => sessionTracker.getSnapshot());
  const [metrics, setMetrics] = useState<MetricSummary[]>(() => perfMetrics.listSummaries());

  useEffect(() => {
    const unsubEvents = eventCollector.subscribe((_raw, nextStats) => {
      setEvents(eventCollector.listEvents());
      setStats(nextStats);
    });
    const unsubSession = sessionTracker.subscribe((nextSession) => {
      setSession(nextSession);
    });
    const unsubPerf = perfMetrics.subscribe(() => {
      setMetrics(perfMetrics.listSummaries());
    });
    return () => {
      unsubEvents();
      unsubSession();
      unsubPerf();
    };
  }, []);

  useEffect(() => {
    const fullRoute = `${location.pathname}${location.search}`;
    sessionTracker.recordNavigation(location.pathname);
    eventCollector.record(
      'navigation',
      'route.viewed',
      {
        pathname: location.pathname,
        hasQuery: location.search.length > 0,
      },
      fullRoute,
    );
  }, [location.pathname, location.search]);

  const openPanel = useCallback(() => setIsPanelOpen(true), []);
  const closePanel = useCallback(() => setIsPanelOpen(false), []);
  const togglePanel = useCallback(() => setIsPanelOpen((current) => !current), []);

  const track = useCallback(
    (
      category: TelemetryCategory,
      name: string,
      payload?: Record<string, string | number | boolean | null | undefined>,
    ) => {
      eventCollector.record(category, name, payload, `${location.pathname}${location.search}`);
    },
    [location.pathname, location.search],
  );

  const flushBuffer = useCallback(() => {
    const batch = eventCollector.flush();
    return batch?.eventCount ?? 0;
  }, []);

  const clearAll = useCallback(() => {
    eventCollector.clear();
    perfMetrics.clear();
  }, []);

  const value = useMemo<TelemetryContextValue>(
    () => ({
      isPanelOpen,
      openPanel,
      closePanel,
      togglePanel,
      track,
      flushBuffer,
      clearAll,
      events,
      stats,
      session,
      metrics,
    }),
    [
      isPanelOpen,
      openPanel,
      closePanel,
      togglePanel,
      track,
      flushBuffer,
      clearAll,
      events,
      stats,
      session,
      metrics,
    ],
  );

  return <TelemetryContext.Provider value={value}>{children}</TelemetryContext.Provider>;
}

export function useTelemetry(): TelemetryContextValue {
  return useContext(TelemetryContext);
}
