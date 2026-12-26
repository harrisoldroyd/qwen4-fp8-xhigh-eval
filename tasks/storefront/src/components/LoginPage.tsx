import { useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../api/client';
import { buildPostLoginUrl } from '../lib/authRedirect';
import { sanitizeReturnPath } from '../lib/returnPath';
import { useAuth } from '../state/AuthProvider';
import { useCart } from '../state/CartProvider';

interface LoginLocationState {
  from?: string;
}

export function LoginPage() {
  const [email, setEmail] = useState('ada@example.com');
  const [password, setPassword] = useState('password123');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const { signIn } = useAuth();
  const { loginAndMerge } = useCart();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const rawFrom =
    (location.state as LoginLocationState | null)?.from ?? searchParams.get('next');
  const from = sanitizeReturnPath(rawFrom);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const session = await api.login(email, password);
      signIn(session);
      await loginAndMerge(session.user);
      navigate(buildPostLoginUrl(from, session.token));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not sign you in.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="auth-page">
      <div className="auth-card">
        <p className="eyebrow">Welcome back</p>
        <h1>Sign in</h1>
        <p className="muted">Your guest cart will be merged with your saved cart.</p>
        {error ? (
          <p className="form-error" role="alert">
            {error}
          </p>
        ) : null}
        <form onSubmit={handleSubmit}>
          <label className="field">
            <span>Email</span>
            <input
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              autoComplete="email"
            />
          </label>
          <label className="field">
            <span>Password</span>
            <input
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              autoComplete="current-password"
            />
          </label>
          <button type="submit" className="button primary" disabled={submitting}>
            {submitting ? 'Signing in…' : 'Sign in'}
          </button>
        </form>
        <p className="muted small">
          New here? <Link to="/register">Create an account</Link>
        </p>
        <p className="demo-hint">Demo account: ada@example.com / password123</p>
      </div>
    </section>
  );
}
