import { useMemo, useState } from 'react';
import type { CartItem, ShippingMethod } from '../../api/types';
import { DEFAULT_SHIPPING_COUNTRY, SHIPPING_COUNTRIES } from '../../lib/countries';
import { formatCents } from '../../lib/format';
import { resolveShippingZone } from './addressFormatter';
import { estimateParcelWeightGrams, formatDeliveryWindow } from './shippingEstimator';
import { SHIPPING_RATES } from '../../lib/orderSummary';

interface ShippingEstimatorWidgetProps {
  items: CartItem[];
}

export function ShippingEstimatorWidget({ items }: ShippingEstimatorWidgetProps) {
  const [country, setCountry] = useState(DEFAULT_SHIPPING_COUNTRY);
  const [method, setMethod] = useState<ShippingMethod>('standard');

  const zone = useMemo(() => resolveShippingZone(country), [country]);
  const [minDays, maxDays] = method === 'express' ? zone.expressDays : zone.standardDays;
  const eta = useMemo(() => formatDeliveryWindow(minDays, maxDays), [minDays, maxDays]);
  const weightGrams = useMemo(() => estimateParcelWeightGrams(items), [items]);
  const shippingCents = SHIPPING_RATES[method];

  return (
    <div className="shipping-estimator" data-testid="shipping-estimator">
      <h3>Estimate shipping &amp; delivery</h3>
      <div className="estimator-controls">
        <label className="field">
          <span>Destination</span>
          <select
            aria-label="Estimate destination country"
            value={country}
            onChange={(event) => setCountry(event.target.value)}
          >
            {SHIPPING_COUNTRIES.map((entry) => (
              <option key={entry.code} value={entry.code}>
                {entry.name}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Speed</span>
          <select
            aria-label="Estimate shipping speed"
            value={method}
            onChange={(event) => setMethod(event.target.value as ShippingMethod)}
          >
            <option value="standard">Standard ({formatCents(SHIPPING_RATES.standard)})</option>
            <option value="express">Express ({formatCents(SHIPPING_RATES.express)})</option>
          </select>
        </label>
      </div>
      <dl className="estimator-readout">
        <div>
          <dt>Carrier</dt>
          <dd>{zone.carrier}</dd>
        </div>
        <div>
          <dt>Estimated window</dt>
          <dd data-testid="estimator-eta">
            {eta} ({minDays}–{maxDays} business days)
          </dd>
        </div>
        <div>
          <dt>Estimated parcel</dt>
          <dd>{(weightGrams / 1000).toFixed(2)} kg</dd>
        </div>
        <div>
          <dt>Rate</dt>
          <dd data-testid="estimator-rate">{formatCents(shippingCents)}</dd>
        </div>
      </dl>
    </div>
  );
}
