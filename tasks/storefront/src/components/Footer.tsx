import { useTelemetry } from '../features/telemetry/TelemetryProvider';

export function Footer() {
  const { isPanelOpen, togglePanel, stats } = useTelemetry();

  return (
    <footer className="site-footer">
      <p>Northwind Supply · Small-batch goods since 2014</p>
      <div className="footer-right">
        <p className="muted">Demo storefront. No payments are processed.</p>
        <button
          type="button"
          className="link-button small"
          onClick={togglePanel}
          aria-expanded={isPanelOpen}
          data-testid="toggle-diagnostics"
        >
          Diagnostics ({stats.bufferedCount})
        </button>
      </div>
    </footer>
  );
}
