import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it } from 'vitest';
import { __setMockLatency } from '../../src/api/client';
import { LoginPage } from '../../src/components/LoginPage';
import { buildPostLoginUrl } from '../../src/lib/authRedirect';
import { render } from '@testing-library/react';
import { AuthProvider } from '../../src/state/AuthProvider';
import { CartProvider } from '../../src/state/CartProvider';

describe('regression d4: session token is not placed in the URL', () => {
  beforeEach(() => {
    __setMockLatency(0);
  });

  it('buildPostLoginUrl never appends a token query parameter', () => {
    const url = buildPostLoginUrl('/', 'sess_1_usr-ada');
    expect(url).not.toContain('token=');
    expect(url).not.toContain('sess_1_usr-ada');
    expect(url).toBe('/');

    const withHash = buildPostLoginUrl('/cart#section', 'sess_2_usr-grace');
    expect(withHash).toBe('/cart#section');
    expect(withHash).not.toContain('token=');
  });

  it('login navigation does not carry the token', async () => {
    const user = userEvent.setup();
    let loc = '';
    function Capture() {
      const location = useLocation();
      loc = location.pathname + location.search;
      return null;
    }

    render(
      <MemoryRouter initialEntries={['/login']}>
        <AuthProvider>
          <CartProvider>
            <Routes>
              <Route path="/login" element={<LoginPage />} />
              <Route path="/" element={<Capture />} />
            </Routes>
          </CartProvider>
        </AuthProvider>
      </MemoryRouter>,
    );

    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(loc).toBe('/'));
    expect(loc).not.toContain('token=');
  });
});
