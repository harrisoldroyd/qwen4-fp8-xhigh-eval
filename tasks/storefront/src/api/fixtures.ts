import type { Discount, Product, Review } from './types';

export const PRODUCTS: Product[] = [
  {
    id: 'aurora-mug',
    name: 'Aurora Enamel Mug',
    description:
      'A speckled enamel mug with a rolled rim and a generous handle. Holds 350ml and shrugs off campfire mornings.',
    priceCents: 1800,
    category: 'kitchen',
    maxQuantity: 8,
    stock: 24,
    rating: 4.6,
    accent: '#b65f43',
    tags: ['enamel', 'camp', 'drinkware'],
  },
  {
    id: 'field-notebook',
    name: 'Field Notebook',
    description:
      'Pocket-sized, thread-bound and stubbornly durable. 96 pages of warm white paper that takes pencil and ink alike.',
    priceCents: 950,
    category: null,
    maxQuantity: 12,
    stock: 41,
    rating: 4.8,
    accent: '#5b6472',
    tags: ['paper', 'writing'],
  },
  {
    id: 'canvas-apron',
    name: 'Workshop Canvas Apron',
    description:
      'Heavyweight cotton canvas with crossed straps, two deep pockets and a finish that softens with every wash.',
    priceCents: 4200,
    category: 'kitchen',
    maxQuantity: 4,
    stock: 9,
    rating: 4.4,
    accent: '#556b5d',
    tags: ['canvas', 'workshop'],
  },
  {
    id: 'brass-ruler',
    name: 'Machined Brass Ruler',
    description:
      'A 15cm solid brass rule with etched metric and imperial markings. Weighty enough to stay put on a drafting table.',
    priceCents: 1600,
    category: 'office',
    maxQuantity: 6,
    stock: 18,
    rating: 4.7,
    accent: '#a47b35',
    tags: ['brass', 'desk'],
  },
  {
    id: 'linen-tote',
    name: 'Washed Linen Tote',
    description:
      'Stonewashed linen with a reinforced base and an inside pocket. Folds flat, carries far more than it should.',
    priceCents: 3200,
    category: 'carry',
    maxQuantity: 5,
    stock: 14,
    rating: 4.3,
    accent: '#8a7a63',
    tags: ['linen', 'bag'],
  },
  {
    id: 'walnut-tray',
    name: 'Walnut Serving Tray',
    description:
      'Solid black walnut, hand-finished with oil and beeswax. Routed handles and a softly chamfered edge.',
    priceCents: 5600,
    category: 'kitchen',
    maxQuantity: 3,
    stock: 6,
    rating: 4.9,
    accent: '#6d4b36',
    tags: ['wood', 'kitchen'],
  },
  {
    id: 'traveler-pen',
    name: 'Traveler Fountain Pen',
    description:
      'A compact brass fountain pen that posts to full length. Ships with one fine steel nib and a converter.',
    priceCents: 2400,
    category: 'office',
    maxQuantity: 6,
    stock: 22,
    rating: 4.5,
    accent: '#3f5a72',
    tags: ['pen', 'brass'],
  },
  {
    id: 'wool-blanket',
    name: 'Ribbed Wool Blanket',
    description:
      'Loomed from undyed lambswool in a deep rib. Warm without weight, with a hand-knotted fringe.',
    priceCents: 8900,
    category: 'home',
    maxQuantity: 2,
    stock: 5,
    rating: 4.8,
    accent: '#7a6f62',
    tags: ['wool', 'home'],
  },
  {
    id: 'pour-over',
    name: 'Ceramic Pour-Over Set',
    description:
      'A glazed stoneware dripper and matching carafe. The wide cone rewards a slow, even pour.',
    priceCents: 6800,
    category: 'kitchen',
    maxQuantity: 3,
    stock: 7,
    rating: 4.6,
    accent: '#4f6b6d',
    tags: ['coffee', 'ceramic'],
  },
  {
    id: 'keyring',
    name: 'Leather Key Fob',
    description:
      'Vegetable-tanned leather folded over a solid brass ring and secured with a single copper rivet.',
    priceCents: 1400,
    category: 'carry',
    maxQuantity: 10,
    stock: 33,
    rating: 4.2,
    accent: '#8b5a3c',
    tags: ['leather', 'edc'],
  },
];

export const DISCOUNTS: Discount[] = [
  { code: 'SAVE10', percentOff: 10, label: '10% off your order' },
  { code: 'WELCOME15', percentOff: 15, label: '15% off your first order' },
];

const now = '2026-09-18T10:12:00.000Z';

export const REVIEWS: Review[] = [
  {
    id: 'rev-1',
    productId: 'aurora-mug',
    author: 'Priya N.',
    rating: 5,
    body: 'Survived a week in the Lakes and still looks new. The handle is the right size for a gloved hand.',
    createdAt: '2026-09-02T08:30:00.000Z',
  },
  {
    id: 'rev-2',
    productId: 'aurora-mug',
    author: 'Tom R.',
    rating: 4,
    body: 'Lovely weight. Mine arrived with a tiny chip on the base, but the support team sorted it the same day.',
    createdAt: '2026-08-21T16:05:00.000Z',
  },
  {
    id: 'rev-3',
    productId: 'field-notebook',
    author: 'Ines C.',
    rating: 5,
    body: 'The paper is a joy with a fountain pen. No feathering, no bleed-through.',
    createdAt: '2026-09-11T12:00:00.000Z',
  },
  {
    id: 'rev-4',
    productId: 'walnut-tray',
    author: 'Marcus H.',
    rating: 5,
    body: 'Beautiful grain and a very satisfying weight. It has barely left the table since it arrived.',
    createdAt: now,
  },
];
