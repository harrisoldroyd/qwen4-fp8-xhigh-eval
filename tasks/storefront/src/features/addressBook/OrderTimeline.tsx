import { useMemo, useState } from 'react';
import type { Order } from '../../api/types';
import { resolveShippingZone } from './addressFormatter';
import { addBusinessDays, formatDeliveryWindow } from './shippingEstimator';

export interface TimelineMilestone {
  id: string;
  stage: Order['status'];
  title: string;
  detail: string;
  timestamp: string | null;
  completed: boolean;
  current: boolean;
}

const STAGE_ORDER: Order['status'][] = ['confirmed', 'packing', 'shipped', 'delivered'];

export function buildTrackingCode(orderId: string, country: string): string {
  const numeric = orderId.replace(/[^0-9]/g, '') || '1000';
  const prefix = country.trim().toUpperCase().slice(0, 2) || 'NW';
  return `NW-${prefix}-${numeric.padStart(6, '0')}`;
}

export function buildOrderTimeline(order: Order): TimelineMilestone[] {
  const placedDate = new Date(order.createdAt);
  const currentIndex = STAGE_ORDER.indexOf(order.status);
  const zone = resolveShippingZone(order.address.country);
  const [minDays, maxDays] =
    order.shippingMethod === 'express' ? zone.expressDays : zone.standardDays;

  const packingDate = new Date(placedDate.getTime() + 4 * 60 * 60 * 1000);
  const shippedDate = addBusinessDays(placedDate, 1);
  const deliveredDate = addBusinessDays(placedDate, minDays);

  const specs: {
    stage: Order['status'];
    title: string;
    detail: string;
    estimatedDate: Date;
  }[] = [
    {
      stage: 'confirmed',
      title: 'Order confirmed',
      detail: `Received ${order.items.reduce((sum, item) => sum + item.quantity, 0)} piece(s) for dispatch.`,
      estimatedDate: placedDate,
    },
    {
      stage: 'packing',
      title: 'Packed at Bristol studio',
      detail: 'Inspected, wrapped in kraft paper and labelled for transit.',
      estimatedDate: packingDate,
    },
    {
      stage: 'shipped',
      title: `Handed to ${zone.carrier}`,
      detail: `In transit to ${order.address.city}, ${order.address.country}.`,
      estimatedDate: shippedDate,
    },
    {
      stage: 'delivered',
      title: 'Delivered',
      detail: `Estimated arrival window ${formatDeliveryWindow(minDays, maxDays, placedDate)}.`,
      estimatedDate: deliveredDate,
    },
  ];

  return specs.map((spec, index) => ({
    id: `${order.id}-${spec.stage}`,
    stage: spec.stage,
    title: spec.title,
    detail: spec.detail,
    timestamp: index <= currentIndex ? spec.estimatedDate.toISOString() : null,
    completed: index <= currentIndex,
    current: index === currentIndex,
  }));
}

function formatShortTimestamp(iso: string): string {
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'UTC',
  }).format(new Date(iso));
}

export function OrderTimeline({ order }: { order: Order }) {
  const [expanded, setExpanded] = useState(true);
  const zone = useMemo(() => resolveShippingZone(order.address.country), [order.address.country]);
  const milestones = useMemo(() => buildOrderTimeline(order), [order]);
  const trackingCode = useMemo(
    () => buildTrackingCode(order.id, order.address.country),
    [order.id, order.address.country],
  );
  const [minDays, maxDays] =
    order.shippingMethod === 'express' ? zone.expressDays : zone.standardDays;
  const etaWindow = useMemo(
    () => formatDeliveryWindow(minDays, maxDays, new Date(order.createdAt)),
    [minDays, maxDays, order.createdAt],
  );

  return (
    <section className="order-timeline" aria-label="Shipment tracking" data-testid="order-timeline">
      <div className="timeline-header">
        <div>
          <p className="eyebrow">Shipment tracking</p>
          <h2>{zone.carrier}</h2>
          <p className="muted small">
            Tracking <code>{trackingCode}</code> · Zone: {zone.label} · Est. delivery {etaWindow}
          </p>
        </div>
        <button
          type="button"
          className="link-button"
          aria-expanded={expanded}
          onClick={() => setExpanded((current) => !current)}
        >
          {expanded ? 'Hide timeline' : 'Show timeline'}
        </button>
      </div>

      {expanded ? (
        <ol className="timeline-list">
          {milestones.map((milestone) => (
            <li
              key={milestone.id}
              className={
                milestone.current
                  ? 'timeline-item current'
                  : milestone.completed
                    ? 'timeline-item completed'
                    : 'timeline-item'
              }
            >
              <span className="timeline-marker" aria-hidden="true" />
              <div className="timeline-copy">
                <div className="timeline-row">
                  <strong>{milestone.title}</strong>
                  {milestone.timestamp ? (
                    <time dateTime={milestone.timestamp}>
                      {formatShortTimestamp(milestone.timestamp)}
                    </time>
                  ) : (
                    <span className="muted small">Pending</span>
                  )}
                </div>
                <p className="muted small">{milestone.detail}</p>
              </div>
            </li>
          ))}
        </ol>
      ) : null}
    </section>
  );
}
