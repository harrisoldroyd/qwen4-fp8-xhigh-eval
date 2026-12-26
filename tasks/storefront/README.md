# Northwind Supply — storefront

A deterministic, customer-facing commerce front end built with React 18, TypeScript, React Router and Vite.

The storefront includes a faceted product catalogue with URL-synced pagination, product detail views with customer reviews, a persistent wishlist drawer with share/import support, side-by-side product comparison, a cart with shipping estimator and discount codes, a checkout flow with a saved address book and delivery guidance, order confirmation with shipment tracking timelines, account sign-in/registration, and an in-memory client diagnostics drawer. Everything runs against an in-memory mock API; the application never opens an external network connection.

## Requirements

- Node.js 22 or newer
- npm 10 or newer

## Quick start

```bash
npm install
npm run dev
```

Vite serves the app at <http://localhost:4173>.

## Scripts

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start the Vite development server |
| `npm run build` | Type-check and produce a production build in `dist/` |
| `npm run typecheck` | Run TypeScript without emitting files |
| `npm test` | Run Vitest suites |
| `npm run test:visible` | Run the visible regression suite |

## Domain notes

- Discount codes are matched case-insensitively after trimming whitespace.
- Order totals apply 8% sales tax to the post-discount subtotal; shipping is untaxed.
- Shipping `region` is optional for international addresses.
- Emptying the cart must leave keyboard focus inside the empty-cart region.
