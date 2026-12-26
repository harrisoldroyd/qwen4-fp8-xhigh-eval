import { useState } from 'react';
import { useTelemetry } from '../telemetry/TelemetryProvider';
import { useToast } from './ToastCenter';

const BANNER_DISMISSED_KEY = 'northwind.promoBanner.dismissed';

interface PromoNotice {
  id: string;
  headline: string;
  code: string;
  detail: string;
}

const PROMO_NOTICES: PromoNotice[] = [
  {
    id: 'autumn-save10',
    headline: 'Autumn studio dispatch',
    code: 'SAVE10',
    detail: 'Use code SAVE10 at checkout for 10% off small-batch pieces.',
  },
  {
    id: 'welcome-15',
    headline: 'First order welcome',
    code: 'WELCOME15',
    detail: 'New customers save 15% with code WELCOME15.',
  },
];

function readDismissed(): boolean {
  try {
    return window.sessionStorage.getItem(BANNER_DISMISSED_KEY) === '1';
  } catch {
    return false;
  }
}

export function PromoBanner() {
  const [dismissed, setDismissed] = useState<boolean>(readDismissed);
  const [activeIndex, setActiveIndex] = useState(0);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);
  const { notify } = useToast();
  const { track } = useTelemetry();

  if (dismissed) {
    return null;
  }

  const notice = PROMO_NOTICES[activeIndex];

  function handleDismiss() {
    setDismissed(true);
    try {
      window.sessionStorage.setItem(BANNER_DISMISSED_KEY, '1');
    } catch {
      // Ignore storage errors in private sessions.
    }
    track('promo', 'banner.dismissed', { noticeId: notice.id });
  }

  function handleCopyCode() {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(notice.code).catch(() => {});
    }
    setCopiedCode(notice.code);
    track('promo', 'banner.code_copied', { code: notice.code });
    notify({
      title: `Copied ${notice.code}`,
      detail: 'Apply this code in your cart or checkout summary.',
      tone: 'success',
    });
  }

  function handleCycle() {
    const nextIndex = (activeIndex + 1) % PROMO_NOTICES.length;
    setActiveIndex(nextIndex);
    setCopiedCode(null);
  }

  return (
    <div className="promo-banner" role="region" aria-label="Storefront offers" data-testid="promo-banner">
      <div className="promo-banner-inner">
        <span className="promo-pill">{notice.headline}</span>
        <span className="promo-copy">{notice.detail}</span>
        <div className="promo-actions">
          <button
            type="button"
            className="promo-code-btn"
            onClick={handleCopyCode}
            aria-label={`Copy discount code ${notice.code}`}
          >
            {copiedCode === notice.code ? `Copied ${notice.code}` : `Copy ${notice.code}`}
          </button>
          <button
            type="button"
            className="promo-cycle-btn"
            onClick={handleCycle}
            aria-label="Next offer"
          >
            Next offer
          </button>
          <button
            type="button"
            className="promo-dismiss-btn"
            onClick={handleDismiss}
            aria-label="Dismiss promotion banner"
          >
            ×
          </button>
        </div>
      </div>
    </div>
  );
}
