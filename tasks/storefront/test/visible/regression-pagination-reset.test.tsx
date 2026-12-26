import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { __setMockLatency } from '../../src/api/client';
import { ProductList } from '../../src/components/ProductList';
import { renderPlain } from '../helpers';

describe('regression d15: filter changes reset the page param', () => {
  beforeEach(() => {
    __setMockLatency(0);
  });

  it('changing filters from a stale page param does not leave a blank grid', async () => {
    const user = userEvent.setup();
    // Unfiltered catalogue has 12 products (6 per page). Start on page 2.
    renderPlain(<ProductList />, '/?page=2');

    await screen.findByRole('heading', { name: 'Traveler Fountain Pen' });

    // Now narrow to kitchen (4 products -> single page). The stale page=2
    // must be dropped so the grid is not blank.
    await user.selectOptions(screen.getByLabelText('Category'), 'kitchen');

    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Aurora Enamel Mug' })).toBeInTheDocument(),
    );
    expect(document.querySelectorAll('.product-card').length).toBe(4);
    expect(document.body.textContent).not.toContain('No pieces match');
  });
});
