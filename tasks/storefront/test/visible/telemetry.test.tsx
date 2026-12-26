import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { Footer } from '../../src/components/Footer';
import { EventCollector } from '../../src/features/telemetry/eventCollector';
import { PerfMetricsStore } from '../../src/features/telemetry/perfMetrics';
import { SessionTracker } from '../../src/features/telemetry/sessionTracker';
import { TelemetryDebugPanel } from '../../src/features/telemetry/TelemetryDebugPanel';
import { buildTelemetryDigest } from '../../src/features/telemetry/telemetryProcessor';
import { TelemetryProvider } from '../../src/features/telemetry/TelemetryProvider';

describe('telemetry', () => {
  it('opens the diagnostics drawer from the footer and flushes buffered events', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={['/']}>
        <TelemetryProvider>
          <Footer />
          <TelemetryDebugPanel />
        </TelemetryProvider>
      </MemoryRouter>,
    );

    await user.click(screen.getByTestId('toggle-diagnostics'));
    expect(screen.getByTestId('telemetry-debug-panel')).toBeInTheDocument();
    expect(screen.getByText('route.viewed')).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: 'Funnel' }));
    expect(screen.getByText('browse')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Flush batch' }));
    expect(screen.getByRole('status')).toHaveTextContent('Flushed');
  });

  it('aggregates percentiles and funnel digest metrics', () => {
    const collector = new EventCollector(50);
    collector.record('navigation', 'route.viewed', { pathname: '/' }, '/');
    collector.record('navigation', 'route.viewed', { pathname: '/product/aurora-mug' }, '/product/aurora-mug');
    collector.record('catalogue', 'filter.category', { category: 'kitchen' }, '/?category=kitchen');

    const tracker = new SessionTracker(1000);
    tracker.recordNavigation('/', 1000);
    tracker.recordNavigation('/product/aurora-mug', 1500);
    tracker.recordNavigation('/cart', 2200);

    const perf = new PerfMetricsStore();
    perf.setBudget('catalogue.fetch', 50);
    perf.recordDuration('catalogue.fetch', 12);
    perf.recordDuration('catalogue.fetch', 24);
    perf.recordDuration('catalogue.fetch', 95);

    const digest = buildTelemetryDigest(
      collector.listEvents(),
      tracker.getSnapshot(),
      perf.listSummaries(),
    );

    expect(digest.eventCount).toBe(3);
    expect(digest.funnel.reachedCount).toBe(3);
    expect(digest.funnel.furthestStage).toBe('cart');
    expect(digest.topProducts[0]).toEqual({ productId: 'aurora-mug', views: 1 });
    expect(digest.slowOperations).toHaveLength(1);
    expect(digest.slowOperations[0].health).toBe('slow');
  });
});
