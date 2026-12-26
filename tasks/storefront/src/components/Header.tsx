import { Link, NavLink } from 'react-router-dom';
import { useWishlist } from '../features/wishlist/WishlistProvider';
import { useAuth } from '../state/AuthProvider';
import { useCart } from '../state/CartProvider';

export function Header() {
  const { items } = useCart();
  const { user, signOut } = useAuth();
  const { items: wishlistItems, openDrawer } = useWishlist();
  const itemCount = items.reduce((count, item) => count + item.quantity, 0);

  return (
    <header className="site-header">
      <Link to="/" className="brand">
        <span className="brand-mark" aria-hidden="true">
          N
        </span>
        <span>
          Northwind Supply
          <small>Considered goods for everyday work</small>
        </span>
      </Link>
      <nav className="site-nav" aria-label="Main">
        <NavLink to="/" end>
          Shop
        </NavLink>
        <NavLink to="/orders">Orders</NavLink>
        <button
          type="button"
          className="link-button nav-wishlist-btn"
          onClick={openDrawer}
          aria-label={`Saved items, ${wishlistItems.length} saved`}
          data-testid="open-wishlist"
        >
          Saved
          {wishlistItems.length > 0 ? (
            <span className="nav-badge" data-testid="wishlist-count">
              {wishlistItems.length}
            </span>
          ) : null}
        </button>
        {user ? (
          <button type="button" className="link-button" onClick={signOut}>
            Sign out {user.name.split(' ')[0]}
          </button>
        ) : (
          <NavLink to="/login">Sign in</NavLink>
        )}
        <NavLink to="/cart" className="cart-link" aria-label={`Cart, ${itemCount} items`}>
          Cart
          {itemCount > 0 ? (
            <span className="cart-count" data-testid="cart-count">
              {itemCount}
            </span>
          ) : null}
        </NavLink>
      </nav>
    </header>
  );
}
