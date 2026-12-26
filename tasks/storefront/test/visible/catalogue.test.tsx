import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { ProductList } from '../../src/components/ProductList';
import { __setMockLatency } from '../../src/api/client';
import { renderPlain } from '../helpers';

describe('catalogue', () => {
  it('filters products by a search term', async () => {
    __setMockLatency(0);
    const user = userEvent.setup();
    renderPlain(<ProductList />);

    expect(
      await screen.findByRole('heading', { name: 'Aurora Enamel Mug' }),
    ).toBeInTheDocument();

    await user.type(screen.getByLabelText('Search products'), 'brass');

    await waitFor(() =>
      expect(
        screen.queryByRole('heading', { name: 'Aurora Enamel Mug' }),
      ).not.toBeInTheDocument(),
    );
    expect(
      screen.getByRole('heading', { name: 'Machined Brass Ruler' }),
    ).toBeInTheDocument();
  });
});
