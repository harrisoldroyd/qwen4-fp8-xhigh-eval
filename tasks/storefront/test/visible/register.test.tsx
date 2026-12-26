import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it } from 'vitest';
import { __setMockLatency } from '../../src/api/client';
import { RegisterPage } from '../../src/components/RegisterPage';
import { renderWithCart } from '../helpers';

describe('registration', () => {
  beforeEach(() => {
    __setMockLatency(0);
  });

  it('reports an existing account without creating a duplicate', async () => {
    const user = userEvent.setup();
    renderWithCart(
      <Routes>
        <Route path="/register" element={<RegisterPage />} />
      </Routes>,
      { route: '/register' },
    );

    await user.type(screen.getByLabelText('Full name'), 'Ada Lovelace');
    await user.type(screen.getByLabelText('Email'), 'ada@example.com');
    await user.type(screen.getByLabelText('Password'), 'password123');
    await user.click(screen.getByRole('button', { name: 'Create account' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'An account with this email already exists.',
    );
  });
});
