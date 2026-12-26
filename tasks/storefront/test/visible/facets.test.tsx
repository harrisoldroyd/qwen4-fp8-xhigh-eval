import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it } from 'vitest';
import { __setMockLatency } from '../../src/api/client';
import { ProductList } from '../../src/components/ProductList';
import { PromoBanner } from '../../src/features/facets/PromoBanner';
import { ToastCenter, ToastProvider } from '../../src/features/facets/ToastCenter';
import { renderPlain } from '../helpers';

describe('catalogue facets and storefront banners', () => {
  beforeEach(() => {
    __setMockLatency(0);
  });

  it('refines products via price histogram facets and clears active chips', async () => {
    const user = userEvent.setup();
    renderPlain(<ProductList />, '/');

    expect(
      await screen.findByRole('heading', { name: 'Walnut Serving Tray' }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Under \$20/ }));

    await waitFor(() =>
      expect(
        screen.queryByRole('heading', { name: 'Walnut Serving Tray' }),
      ).not.toBeInTheDocument(),
    );
    expect(screen.getByRole('heading', { name: 'Field Notebook' })).toBeInTheDocument();
    expect(screen.getByTestId('active-filter-chips')).toHaveTextContent('Price:');

    await user.click(screen.getByRole('button', { name: 'Clear facets' }));
    expect(
      await screen.findByRole('heading', { name: 'Walnut Serving Tray' }),
    ).toBeInTheDocument();
  });

  it('copies a promo code with a toast notice and dismisses the banner', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <ToastProvider>
          <PromoBanner />
          <ToastCenter />
        </ToastProvider>
      </MemoryRouter>,
    );

    await user.click(screen.getByRole('button', { name: 'Copy discount code SAVE10' }));
    expect(screen.getByTestId('toast-center')).toHaveTextContent('Copied SAVE10');

    await user.click(screen.getByRole('button', { name: 'Dismiss promotion banner' }));
    expect(screen.queryByTestId('promo-banner')).not.toBeInTheDocument();
  });
});
