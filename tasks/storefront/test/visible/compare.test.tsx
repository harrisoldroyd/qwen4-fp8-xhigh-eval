import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it } from 'vitest';
import { __setMockLatency } from '../../src/api/client';
import { CompareBar } from '../../src/features/compare/CompareBar';
import { buildComparisonSummary } from '../../src/features/compare/compareMetrics';
import { CompareModal } from '../../src/features/compare/CompareModal';
import { CompareProvider } from '../../src/features/compare/CompareProvider';
import { CompareToggleButton } from '../../src/features/compare/CompareToggleButton';
import { AuthProvider } from '../../src/state/AuthProvider';
import { CartProvider } from '../../src/state/CartProvider';
import { productFixture } from '../helpers';

describe('compare', () => {
  beforeEach(() => {
    __setMockLatency(0);
  });

  it('compares two products side by side and toggles identical rows', async () => {
    const user = userEvent.setup();
    const mug = productFixture('aurora-mug');
    const ruler = productFixture('brass-ruler');

    render(
      <MemoryRouter>
        <AuthProvider>
          <CartProvider>
            <CompareProvider>
              <CompareToggleButton product={mug} />
              <CompareToggleButton product={ruler} />
              <CompareBar />
              <CompareModal />
            </CompareProvider>
          </CartProvider>
        </AuthProvider>
      </MemoryRouter>,
    );

    await user.click(screen.getByRole('button', { name: 'Compare Aurora Enamel Mug' }));
    await user.click(screen.getByRole('button', { name: 'Compare Machined Brass Ruler' }));

    expect(screen.getByTestId('compare-bar')).toHaveTextContent('Compare (2/4)');

    await user.click(screen.getByTestId('open-compare-modal'));
    expect(screen.getByTestId('compare-modal')).toBeInTheDocument();
    expect(screen.getByText('Comparing 2 pieces')).toBeInTheDocument();

    await user.click(screen.getByLabelText('Highlight differences only'));
    expect(screen.queryByRole('rowheader', { name: 'Collection tier' })).not.toBeInTheDocument();
    expect(screen.getByRole('rowheader', { name: 'Price' })).toBeInTheDocument();
  });

  it('identifies shared tags and highest rating across compared products', () => {
    const ruler = productFixture('brass-ruler');
    const pen = productFixture('traveler-pen');
    const summary = buildComparisonSummary([ruler, pen]);

    expect(summary.sharedTags).toEqual(['brass']);
    expect(summary.highestRatingId).toBe('brass-ruler');
    expect(summary.lowestPriceId).toBe('brass-ruler');
  });
});
