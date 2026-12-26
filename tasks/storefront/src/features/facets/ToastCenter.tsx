import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';

export type ToastTone = 'info' | 'success' | 'warning' | 'error';

export interface ToastItem {
  id: string;
  title: string;
  detail?: string;
  tone: ToastTone;
  durationMs: number;
}

export interface ToastInput {
  title: string;
  detail?: string;
  tone?: ToastTone;
  durationMs?: number;
}

export interface ToastContextValue {
  toasts: ToastItem[];
  notify: (input: ToastInput) => string;
  dismiss: (id: string) => void;
  clearToasts: () => void;
}

const DEFAULT_DURATION_MS = 4000;
const MAX_VISIBLE_TOASTS = 4;

const NOOP_TOAST: ToastContextValue = {
  toasts: [],
  notify: () => '',
  dismiss: () => {},
  clearToasts: () => {},
};

const ToastContext = createContext<ToastContextValue>(NOOP_TOAST);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const timersRef = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const seqRef = useRef(0);

  const dismiss = useCallback((id: string) => {
    const existing = timersRef.current.get(id);
    if (existing) {
      clearTimeout(existing);
      timersRef.current.delete(id);
    }
    setToasts((current) => current.filter((item) => item.id !== id));
  }, []);

  const clearToasts = useCallback(() => {
    for (const timer of timersRef.current.values()) {
      clearTimeout(timer);
    }
    timersRef.current.clear();
    setToasts([]);
  }, []);

  const notify = useCallback(
    (input: ToastInput): string => {
      const id = `toast-${++seqRef.current}`;
      const durationMs = input.durationMs ?? DEFAULT_DURATION_MS;
      const item: ToastItem = {
        id,
        title: input.title,
        detail: input.detail,
        tone: input.tone ?? 'info',
        durationMs,
      };
      setToasts((current) => [...current.slice(-(MAX_VISIBLE_TOASTS - 1)), item]);
      if (durationMs > 0) {
        const timer = setTimeout(() => {
          dismiss(id);
        }, durationMs);
        timersRef.current.set(id, timer);
      }
      return id;
    },
    [dismiss],
  );

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const timer of timers.values()) {
        clearTimeout(timer);
      }
      timers.clear();
    };
  }, []);

  const value = useMemo<ToastContextValue>(
    () => ({ toasts, notify, dismiss, clearToasts }),
    [toasts, notify, dismiss, clearToasts],
  );

  return <ToastContext.Provider value={value}>{children}</ToastContext.Provider>;
}

export function useToast(): ToastContextValue {
  return useContext(ToastContext);
}

export function ToastCenter() {
  const { toasts, dismiss } = useToast();

  if (toasts.length === 0) {
    return null;
  }

  return (
    <div
      className="toast-stack"
      role="region"
      aria-label="Notifications"
      aria-live="polite"
      data-testid="toast-center"
    >
      {toasts.map((toast) => (
        <div key={toast.id} className={`toast-card toast-${toast.tone}`} role="status">
          <div className="toast-copy">
            <strong>{toast.title}</strong>
            {toast.detail ? <p>{toast.detail}</p> : null}
          </div>
          <button
            type="button"
            className="toast-close"
            onClick={() => dismiss(toast.id)}
            aria-label={`Dismiss notification: ${toast.title}`}
          >
            ×
          </button>
        </div>
      ))}
    </div>
  );
}
