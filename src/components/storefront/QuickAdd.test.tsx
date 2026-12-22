// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import {
  render,
  fireEvent,
  cleanup,
  screen,
  waitFor,
  act,
} from '@testing-library/react'
import { QuickAddDialog, QuickAddProvider } from './QuickAdd'
import { ProductCard } from './ProductCard'
import type {
  StorefrontListingProduct,
  WithSalePrice,
} from '#/server/products/queries'

const getProductBySlug = vi.fn()
const addItem = vi.fn()
const trackPixelEvent = vi.fn()
const recordVisit = vi.fn()

vi.mock('@tanstack/react-router', () => ({
  Link: ({
    children,
    className,
    onClick,
    'aria-label': ariaLabel,
  }: {
    children: React.ReactNode
    className?: string
    onClick?: (e: React.MouseEvent) => void
    'aria-label'?: string
  }) => (
    <a href="#" className={className} onClick={onClick} aria-label={ariaLabel}>
      {children}
    </a>
  ),
  useRouteContext: () => ({ storefrontScope: { brand: 'spades' } }),
  useRouterState: () => '/',
}))

vi.mock('#/server/products/queries', () => ({
  getProductBySlug: (...args: unknown[]) => getProductBySlug(...args),
}))
vi.mock('#/server/analytics/track', () => ({
  recordVisit: (...args: unknown[]) => recordVisit(...args),
}))
vi.mock('#/lib/analytics/visitor-id', () => ({
  getOrCreateVisitorId: () => 'visitor-1',
}))
vi.mock('#/lib/analytics/facebook-pixel', () => ({
  trackPixelEvent: (...args: unknown[]) => trackPixelEvent(...args),
}))
vi.mock('#/lib/analytics/checkout-tracking', () => ({
  trackCheckoutEvent: vi.fn(),
}))
vi.mock('#/lib/analytics/storefront-event', () => ({
  trackStorefrontEvent: vi.fn(),
}))
vi.mock('#/lib/cart/CartContext', () => ({
  useCart: () => ({
    cart: { id: 'cart-1', discount: null },
    addItem,
    itemCount: 1,
    subtotalCents: 79700,
    discountCents: 0,
  }),
}))
vi.mock('#/lib/currency/CurrencyContext', () => ({
  useCurrency: () => ({
    currency: 'PHP',
    rates: {},
    formatPriceWithMarkup: (cents: number) => `₱${(cents / 100).toFixed(2)}`,
    freeShippingProgressForBrowsing: () => null,
  }),
}))
vi.mock('#/lib/utils/money', () => ({
  centsToMajorUnits: (c: number) => c / 100,
  convertCents: (c: number) => c,
  effectiveCurrency: () => 'PHP',
}))
vi.mock('#/lib/i18n/LanguageContext', () => ({
  useLanguage: () => ({
    t: {
      product: {
        size: 'size',
        color: 'color',
        style: 'style',
        outOfStock: 'Out of Stock',
        selectOptions: 'Select options',
        adding: 'Adding...',
        addToCart: 'Add to Cart',
      },
    },
  }),
}))
// The confirmation's own content (shipping quote etc.) has its own deps;
// here it only matters that it appears with the added item.
vi.mock('./AddedToCartPopup', () => ({
  AddedToCartPopup: ({
    item,
  }: {
    item: { productName: string; variantLabel: string }
  }) => (
    <div data-testid="added-popup">
      {item.productName} — {item.variantLabel}
    </div>
  ),
}))

function variant(
  id: string,
  size: string,
  opts: {
    stock?: number
    price?: number
    sale?: number | null
    preOrder?: number
  } = {},
) {
  return {
    id,
    product_id: 'p1',
    size,
    color: null,
    style: null,
    price_cents: opts.price ?? 79700,
    compare_at_price_cents: null,
    is_active: true,
    is_pre_order: opts.preOrder != null,
    pre_order_available: opts.preOrder ?? 0,
    pre_order_arrival_note: null,
    inventory: [{ quantity_available: opts.stock ?? 10 }],
    salePriceCents: opts.sale ?? null,
  }
}

const product = { id: 'p1', slug: 'tee', name: 'Heritage Tee', image: 'a.jpg' }

function renderDialog(
  variants: ReturnType<typeof variant>[],
  initialSize = 'L',
) {
  getProductBySlug.mockResolvedValue({ id: 'p1', variants })
  const onAdded = vi.fn()
  const onClose = vi.fn()
  render(
    <QuickAddDialog
      product={product}
      initialSize={initialSize}
      onClose={onClose}
      onAdded={onAdded}
    />,
  )
  return { onAdded, onClose }
}

function sizeButton(label: string) {
  return screen
    .getAllByRole('button')
    .find((b) => b.textContent.startsWith(label) && b.textContent.length < 12)!
}

describe('QuickAddDialog', () => {
  beforeEach(() => {
    getProductBySlug.mockReset()
    addItem.mockReset()
    addItem.mockResolvedValue({ id: 'cart-1', items: [] })
    trackPixelEvent.mockReset()
    recordVisit.mockReset()
  })
  afterEach(cleanup)

  it('preselects the tapped size and disables sold-out sizes', async () => {
    renderDialog([
      variant('v-s', 'S', { stock: 0 }),
      variant('v-m', 'M'),
      variant('v-l', 'L'),
    ])
    await screen.findByText('Add to Cart')
    expect(getProductBySlug).toHaveBeenCalledWith({
      data: { slug: 'tee', brand: 'spades' },
    })
    expect(sizeButton('L').className).toContain('bg-neutral-950')
    expect((sizeButton('S') as HTMLButtonElement).disabled).toBe(true)
  })

  it('adds the selected variant and quantity — never a price', async () => {
    const { onAdded } = renderDialog([variant('v-m', 'M'), variant('v-l', 'L')])
    await screen.findByText('Add to Cart')
    fireEvent.click(sizeButton('M'))
    fireEvent.click(screen.getByLabelText('Increase quantity'))
    fireEvent.click(screen.getByLabelText('Increase quantity'))
    await act(async () => {
      fireEvent.click(screen.getByText('Add to Cart'))
    })
    expect(addItem).toHaveBeenCalledWith('v-m', 3)
    expect(onAdded).toHaveBeenCalledWith(
      expect.objectContaining({
        productName: 'Heritage Tee',
        variantLabel: 'Size: M, Qty: 3',
      }),
    )
    expect(trackPixelEvent).toHaveBeenCalledWith(
      'AddToCart',
      expect.objectContaining({ value: 797 * 3 }),
    )
    expect(recordVisit).toHaveBeenCalledWith({
      data: expect.objectContaining({
        eventType: 'checkout_start',
        metadata: { variantId: 'v-m', quantity: 3, via: 'quick_add' },
      }),
    })
  })

  it('caps quantity at the stock left for the selected size', async () => {
    renderDialog([variant('v-l', 'L', { stock: 2 })])
    await screen.findByText('Add to Cart')
    const plus = screen.getByLabelText('Increase quantity')
    fireEvent.click(plus)
    fireEvent.click(plus)
    fireEvent.click(plus)
    expect(screen.getByLabelText('Quantity 2')).toBeTruthy()
    expect(plus).toHaveProperty('disabled', true)
  })

  it('sells a pre-order variant as a pre-order, capped at pre-order availability', async () => {
    renderDialog([variant('v-l', 'L', { stock: 0, preOrder: 1 })])
    const button = await screen.findByRole('button', { name: 'Pre-Order' })
    expect(screen.getByText(/This is a pre-order/)).toBeTruthy()
    expect(screen.getByLabelText('Increase quantity')).toHaveProperty(
      'disabled',
      true,
    )
    await act(async () => {
      fireEvent.click(button)
    })
    expect(addItem).toHaveBeenCalledWith('v-l', 1)
  })

  it('shows the sale price with the regular price struck through', async () => {
    renderDialog([variant('v-l', 'L', { price: 79700, sale: 59700 })])
    await screen.findByText('Add to Cart')
    expect(screen.getByText('₱597.00')).toBeTruthy()
    expect(screen.getByText('₱797.00').className).toContain('line-through')
  })

  it('shows the server error and keeps the dialog open when the add fails', async () => {
    addItem.mockRejectedValue(new Error('This item is out of stock'))
    const { onAdded } = renderDialog([variant('v-l', 'L')])
    await screen.findByText('Add to Cart')
    await act(async () => {
      fireEvent.click(screen.getByText('Add to Cart'))
    })
    expect(screen.getByText('This item is out of stock')).toBeTruthy()
    expect(onAdded).not.toHaveBeenCalled()
  })

  it('closes on Escape and on the backdrop', async () => {
    const { onClose } = renderDialog([variant('v-l', 'L')])
    await screen.findByText('Add to Cart')
    fireEvent.keyDown(document, { key: 'Escape' })
    fireEvent.click(screen.getByTestId('quick-add-backdrop'))
    expect(onClose).toHaveBeenCalledTimes(2)
  })
})

describe('ProductCard size pill → quick add', () => {
  beforeEach(() => {
    getProductBySlug.mockReset()
    addItem.mockReset()
    addItem.mockResolvedValue({ id: 'cart-1', items: [] })
  })
  afterEach(cleanup)

  const card = {
    id: 'p1',
    slug: 'tee',
    name: 'Heritage Tee',
    images: ['a.jpg'],
    min_price_cents: 79700,
    total_stock: 20,
    has_pre_order_stock: false,
    salePriceCents: null,
    saleTitle: null,
    sizes: [
      { size: 'M', available: true, low: false, left: null, preorder: false },
      { size: 'L', available: true, low: false, left: null, preorder: false },
    ],
  } as unknown as StorefrontListingProduct & Partial<WithSalePrice>

  it('opens the dialog on the tapped size, then shows the added confirmation', async () => {
    getProductBySlug.mockResolvedValue({
      id: 'p1',
      variants: [variant('v-m', 'M'), variant('v-l', 'L')],
    })
    render(
      <QuickAddProvider>
        <ProductCard product={card} />
      </QuickAddProvider>,
    )
    fireEvent.click(screen.getByLabelText('Quick add size L'))
    expect(screen.getByRole('dialog')).toBeTruthy()
    await screen.findByText('Add to Cart')
    await act(async () => {
      fireEvent.click(screen.getByText('Add to Cart'))
    })
    expect(addItem).toHaveBeenCalledWith('v-l', 1)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.getByTestId('added-popup').textContent).toContain(
      'Heritage Tee — Size: L',
    )
  })
})
