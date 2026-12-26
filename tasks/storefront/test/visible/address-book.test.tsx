import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { Order } from '../../src/api/types';
import { AddressBook } from '../../src/features/addressBook/AddressBook';
import { OrderTimeline } from '../../src/features/addressBook/OrderTimeline';
import { ShippingEstimatorWidget } from '../../src/features/addressBook/ShippingEstimatorWidget';
import { createEmptyAddress } from '../../src/lib/countries';
import { cartItem } from '../helpers';

describe('address book and shipping tools', () => {
  it('selects a seeded address and saves a custom address entry', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();

    render(
      <AddressBook
        userId="usr-ada"
        currentAddress={{
          ...createEmptyAddress(),
          fullName: 'Ada Lovelace',
          email: 'ada@example.com',
          street: '5 Harbour Walk',
          city: 'Bath',
          postcode: 'BA1 2AB',
          country: 'GB',
        }}
        onSelectAddress={onSelect}
      />,
    );

    expect(screen.getByText('Bristol Studio')).toBeInTheDocument();
    await user.click(screen.getAllByRole('button', { name: 'Use address' })[0]);
    expect(onSelect).toHaveBeenCalledWith(
      expect.objectContaining({ street: '12 Rose Lane', city: 'Bristol' }),
    );

    await user.type(screen.getByLabelText('Address label'), 'Bath Cottage');
    await user.click(screen.getByRole('button', { name: 'Save current address' }));
    expect(screen.getByText('Bath Cottage')).toBeInTheDocument();
  });

  it('renders order tracking timeline and updates shipping estimator rates', async () => {
    const user = userEvent.setup();
    const sampleOrder: Order = {
      id: 'ord-1042',
      userId: 'usr-ada',
      items: [cartItem('aurora-mug', 2)],
      address: {
        fullName: 'Ada Lovelace',
        email: 'ada@example.com',
        street: '12 Rose Lane',
        city: 'Bristol',
        region: '',
        postcode: 'BS1 4TH',
        country: 'GB',
      },
      shippingMethod: 'express',
      subtotalCents: 3600,
      discountCents: 0,
      shippingCents: 1499,
      taxCents: 288,
      totalCents: 5387,
      status: 'shipped',
      createdAt: '2026-09-18T10:12:00.000Z',
    };

    render(
      <div>
        <OrderTimeline order={sampleOrder} />
        <ShippingEstimatorWidget items={[cartItem('aurora-mug', 2)]} />
      </div>,
    );

    expect(screen.getByTestId('order-timeline')).toHaveTextContent('NW-GB-001042');
    expect(screen.getByTestId('estimator-rate')).toHaveTextContent('$5.99');

    await user.selectOptions(screen.getByLabelText('Estimate destination country'), 'US');
    await user.selectOptions(screen.getByLabelText('Estimate shipping speed'), 'express');
    expect(screen.getByTestId('estimator-rate')).toHaveTextContent('$14.99');
    expect(screen.getByTestId('shipping-estimator')).toHaveTextContent('FedEx International Connect');
  });
});
