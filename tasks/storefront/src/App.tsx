import type { ReactNode } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { CartPage } from './components/CartPage';
import { CheckoutPage } from './components/CheckoutPage';
import { Footer } from './components/Footer';
import { Header } from './components/Header';
import { LoginPage } from './components/LoginPage';
import { OrderStatusPage } from './components/OrderStatusPage';
import { OrdersPage } from './components/OrdersPage';
import { ProductDetail } from './components/ProductDetail';
import { ProductList } from './components/ProductList';
import { RegisterPage } from './components/RegisterPage';
import { CompareBar } from './features/compare/CompareBar';
import { CompareModal } from './features/compare/CompareModal';
import { CompareProvider } from './features/compare/CompareProvider';
import { PromoBanner } from './features/facets/PromoBanner';
import { ToastCenter, ToastProvider } from './features/facets/ToastCenter';
import { TelemetryDebugPanel } from './features/telemetry/TelemetryDebugPanel';
import { TelemetryProvider } from './features/telemetry/TelemetryProvider';
import { WishlistDrawer } from './features/wishlist/WishlistDrawer';
import { WishlistProvider } from './features/wishlist/WishlistProvider';
import { AuthProvider, useAuth } from './state/AuthProvider';
import { CartProvider } from './state/CartProvider';

function NotFound() {
  return (
    <div className="status-panel">
      <h1>Page not found.</h1>
      <p className="muted">The page you were looking for has moved or never existed.</p>
    </div>
  );
}

function RequireAuth({ children }: { children: ReactNode }) {
  const { token } = useAuth();
  if (!token) {
    return <Navigate to="/login" replace />;
  }
  return <>{children}</>;
}

export default function App() {
  return (
    <ToastProvider>
      <TelemetryProvider>
        <AuthProvider>
          <CartProvider>
            <WishlistProvider>
              <CompareProvider>
                <Header />
                <PromoBanner />
                <main className="site-main">
                  <Routes>
                    <Route path="/" element={<ProductList />} />
                    <Route path="/product/:productId" element={<ProductDetail />} />
                    <Route path="/cart" element={<CartPage />} />
                    <Route path="/checkout" element={<CheckoutPage />} />
                    <Route path="/order/:orderId" element={<OrderStatusPage />} />
                    <Route
                      path="/orders"
                      element={
                        <RequireAuth>
                          <OrdersPage />
                        </RequireAuth>
                      }
                    />
                    <Route path="/login" element={<LoginPage />} />
                    <Route path="/register" element={<RegisterPage />} />
                    <Route path="*" element={<NotFound />} />
                  </Routes>
                </main>
                <Footer />
                <WishlistDrawer />
                <CompareBar />
                <CompareModal />
                <TelemetryDebugPanel />
                <ToastCenter />
              </CompareProvider>
            </WishlistProvider>
          </CartProvider>
        </AuthProvider>
      </TelemetryProvider>
    </ToastProvider>
  );
}
