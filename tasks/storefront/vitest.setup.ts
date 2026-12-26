import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';
import { __resetMockApi } from './src/api/client';
import { resetShippingQuoteCache } from './src/features/addressBook/shippingEstimator';
import { eventCollector } from './src/features/telemetry/eventCollector';
import { perfMetrics } from './src/features/telemetry/perfMetrics';
import { sessionTracker } from './src/features/telemetry/sessionTracker';

afterEach(() => {
  cleanup();
  __resetMockApi();
  resetShippingQuoteCache();
  eventCollector.clear();
  perfMetrics.clear();
  sessionTracker.reset();
  window.sessionStorage.clear();
  window.localStorage.clear();
});
