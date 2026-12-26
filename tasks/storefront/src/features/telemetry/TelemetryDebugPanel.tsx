import { useEffect, useMemo, useState } from 'react';
import {
  TELEMETRY_CATEGORIES,
  eventCollector,
  type TelemetryCategory,
} from './eventCollector';
import { sessionTracker } from './sessionTracker';
import { buildTelemetryDigest } from './telemetryProcessor';
import { useTelemetry } from './TelemetryProvider';

type PanelTab = 'events' | 'funnel' | 'performance';

export function TelemetryDebugPanel() {
  const { isPanelOpen, closePanel, events, stats, session, metrics, flushBuffer, clearAll } =
    useTelemetry();
  const [activeTab, setActiveTab] = useState<PanelTab>('events');
  const [categoryFilter, setCategoryFilter] = useState<TelemetryCategory | 'all'>('all');
  const [searchTerm, setSearchTerm] = useState('');
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!isPanelOpen) {
      return;
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        closePanel();
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isPanelOpen, closePanel]);

  const filteredEvents = useMemo(() => {
    const needle = searchTerm.trim().toLowerCase();
    return events.filter((event) => {
      if (categoryFilter !== 'all' && event.category !== categoryFilter) {
        return false;
      }
      if (!needle) {
        return true;
      }
      return (
        event.name.toLowerCase().includes(needle) ||
        event.route.toLowerCase().includes(needle) ||
        JSON.stringify(event.payload).toLowerCase().includes(needle)
      );
    });
  }, [events, categoryFilter, searchTerm]);

  const digest = useMemo(
    () => buildTelemetryDigest(events, session, metrics),
    [events, session, metrics],
  );

  if (!isPanelOpen) {
    return null;
  }

  const funnelSteps = sessionTracker.getFunnelProgress();

  function handleFlush() {
    const flushed = flushBuffer();
    setStatusMessage(
      flushed > 0 ? `Flushed ${flushed} buffered events.` : 'Buffer is already empty.',
    );
  }

  function handleExport() {
    const json = eventCollector.exportSnapshot();
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(json).catch(() => {});
    }
    setStatusMessage(`Prepared snapshot (${json.length} bytes).`);
  }

  return (
    <aside
      className="telemetry-drawer"
      role="dialog"
      aria-label="Storefront diagnostics"
      data-testid="telemetry-debug-panel"
    >
      <div className="telemetry-header">
        <div>
          <p className="eyebrow">Diagnostics</p>
          <h2>Session {session.sessionId}</h2>
        </div>
        <button
          type="button"
          className="link-button"
          onClick={closePanel}
          aria-label="Close diagnostics"
        >
          Close
        </button>
      </div>

      <div className="telemetry-summary-bar">
        <span>Buffered: {stats.bufferedCount}</span>
        <span>Total: {stats.totalRecorded}</span>
        <span>Page views: {session.pageViews}</span>
        <span>Flushed batches: {stats.flushedBatches}</span>
      </div>

      <div className="telemetry-tabs" role="tablist" aria-label="Diagnostic views">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'events'}
          className={activeTab === 'events' ? 'tab-btn active' : 'tab-btn'}
          onClick={() => setActiveTab('events')}
        >
          Events ({filteredEvents.length})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'funnel'}
          className={activeTab === 'funnel' ? 'tab-btn active' : 'tab-btn'}
          onClick={() => setActiveTab('funnel')}
        >
          Funnel
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'performance'}
          className={activeTab === 'performance' ? 'tab-btn active' : 'tab-btn'}
          onClick={() => setActiveTab('performance')}
        >
          Performance ({metrics.length})
        </button>
      </div>

      {statusMessage ? (
        <p className="telemetry-status" role="status">
          {statusMessage}
        </p>
      ) : null}

      {activeTab === 'events' ? (
        <div className="telemetry-body">
          <div className="telemetry-controls">
            <select
              aria-label="Filter events by category"
              value={categoryFilter}
              onChange={(event) =>
                setCategoryFilter(event.target.value as TelemetryCategory | 'all')
              }
            >
              <option value="all">All categories</option>
              {TELEMETRY_CATEGORIES.map((category) => (
                <option key={category} value={category}>
                  {category}
                </option>
              ))}
            </select>
            <input
              type="search"
              aria-label="Search telemetry events"
              value={searchTerm}
              onChange={(event) => setSearchTerm(event.target.value)}
              placeholder="Filter event name or route"
            />
          </div>
          {filteredEvents.length === 0 ? (
            <p className="muted">No telemetry events match the current filter.</p>
          ) : (
            <ul className="telemetry-event-list">
              {filteredEvents.slice(0, 50).map((event) => (
                <li key={event.id} className="telemetry-event-item">
                  <div className="telemetry-event-meta">
                    <span className="status-pill">{event.category}</span>
                    <strong>{event.name}</strong>
                    <span className="muted">{event.route}</span>
                  </div>
                  {Object.keys(event.payload).length > 0 ? (
                    <code className="telemetry-payload">{JSON.stringify(event.payload)}</code>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}

      {activeTab === 'funnel' ? (
        <div className="telemetry-body">
          <ol className="telemetry-funnel">
            {funnelSteps.map((step) => (
              <li key={step.stage} className={step.reached ? 'reached' : undefined}>
                <span className="status-dot" aria-hidden="true" />
                <span>{step.stage}</span>
                <span className="muted">{step.reached ? 'Reached' : 'Pending'}</span>
              </li>
            ))}
          </ol>
          <p className="muted small">
            Completion: {Math.round(digest.funnel.completionRatio * 100)}% · Route transitions:{' '}
            {digest.routeTransitions} · Filter actions: {digest.filterInteractions}
          </p>
          <p className="muted small">
            Recently viewed products:{' '}
            {session.recentProductIds.length > 0 ? session.recentProductIds.join(', ') : 'None yet'}
          </p>
        </div>
      ) : null}

      {activeTab === 'performance' ? (
        <div className="telemetry-body">
          {metrics.length === 0 ? (
            <p className="muted">No performance timings captured yet.</p>
          ) : (
            <table className="telemetry-perf-table">
              <thead>
                <tr>
                  <th>Operation</th>
                  <th>Count</th>
                  <th>p50</th>
                  <th>p95</th>
                  <th>Health</th>
                </tr>
              </thead>
              <tbody>
                {metrics.map((metric) => (
                  <tr key={metric.name}>
                    <td>{metric.name}</td>
                    <td>{metric.count}</td>
                    <td>{metric.p50Ms}ms</td>
                    <td>{metric.p95Ms}ms</td>
                    <td>
                      <span className={`health-badge health-${metric.health}`}>
                        {metric.health}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      ) : null}

      <div className="telemetry-footer">
        <button type="button" className="button" onClick={handleFlush}>
          Flush batch
        </button>
        <button type="button" className="button" onClick={handleExport}>
          Export JSON
        </button>
        <button
          type="button"
          className="link-button danger"
          onClick={() => {
            clearAll();
            setStatusMessage('Cleared telemetry buffer.');
          }}
        >
          Clear buffer
        </button>
      </div>
    </aside>
  );
}
