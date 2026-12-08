import { useEffect, useState } from 'react'
import { Link, useRouterState } from '@tanstack/react-router'
import { Home, Search, ShoppingBag, Store, User, X } from 'lucide-react'
import { useCart } from '#/lib/cart/CartContext'
import { activeFlagNames, useFeatureFlags } from '#/lib/feature-flags'
import { trackStorefrontEvent } from '#/lib/analytics/storefront-event'
import { SearchOverlay } from './SearchOverlay'
import type { Brand } from '#/server/storefront/domain'

/**
 * Mobile bottom tab bar (ff_bottom_nav, < 768px): Home · Shop · Search ·
 * Cart · Account as a floating black pill. Not shown on product pages
 * (they get a sticky Add to cart bar instead), cart or checkout (they have
 * their own pinned pay/checkout bar), or admin/creator.
 */
type Tab = 'home' | 'shop' | 'search' | 'cart' | 'account'

/** Spades collection slugs for the Shop sheet's quick chips. */
const SPADES_CHIPS: { label: string; slug: string }[] = [
  { label: 'New', slug: 'new-release' },
  { label: 'Best sellers', slug: 'best-sellers' },
  { label: 'Sale', slug: 'clearance-sale' },
  { label: 'Tees', slug: 'graphic-tees' },
  { label: 'Polos', slug: 'polo-shirts' },
  { label: 'Jorts', slug: 'jorts' },
  { label: 'Shorts', slug: 'mesh-shorts' },
  { label: 'Pants', slug: 'pants' },
  { label: 'Jackets', slug: 'jackets' },
]

export function shouldShowTabBar(pathname: string): boolean {
  if (pathname.startsWith('/admin') || pathname.startsWith('/creator')) {
    return false
  }
  if (pathname.startsWith('/checkout') || pathname.startsWith('/cart')) {
    return false
  }
  // /products/<slug> (a product page), but not the /products listing.
  if (/^\/products\/[^/]+/.test(pathname)) return false
  return true
}

function activeTab(pathname: string): Tab | null {
  if (pathname === '/') return 'home'
  if (pathname.startsWith('/products') || pathname.startsWith('/collections')) {
    return 'shop'
  }
  if (pathname.startsWith('/account') || pathname.startsWith('/track')) {
    return 'account'
  }
  return null
}

export function MobileTabBar({ brand }: { brand: Brand }) {
  const flags = useFeatureFlags()
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  const { itemCount } = useCart()
  const [searchOpen, setSearchOpen] = useState(false)
  const [shopOpen, setShopOpen] = useState(false)
  const [hidden, setHidden] = useState(false)

  // Hide while scrolling down, show again on scroll up.
  useEffect(() => {
    let lastY = window.scrollY
    let frame = 0
    function onScroll() {
      if (frame) return
      frame = window.requestAnimationFrame(() => {
        frame = 0
        const y = window.scrollY
        if (Math.abs(y - lastY) < 8) return
        setHidden(y > lastY && y > 120)
        lastY = y
      })
    }
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      window.removeEventListener('scroll', onScroll)
      if (frame) window.cancelAnimationFrame(frame)
    }
  }, [])

  useEffect(() => {
    setShopOpen(false)
    setHidden(false)
  }, [pathname])

  const visible = flags.ff_bottom_nav && shouldShowTabBar(pathname)

  // Keep page content clear of the bar.
  useEffect(() => {
    if (!visible) return
    document.body.classList.add('has-mobile-tab-bar')
    return () => document.body.classList.remove('has-mobile-tab-bar')
  }, [visible])

  if (!visible) return null

  const current = activeTab(pathname)
  function track(tab: Tab) {
    trackStorefrontEvent({
      eventType: 'bottom_nav_click',
      path: pathname,
      brand,
      metadata: { tab, flags: activeFlagNames(flags) },
    })
  }
  const itemClass = (tab: Tab) =>
    `flex flex-1 flex-col items-center gap-0.5 py-2 text-[10px] font-medium ${
      current === tab ? 'text-white' : 'text-neutral-400'
    }`

  return (
    <>
      <nav
        aria-label="Main"
        className={`fixed inset-x-3 bottom-[max(0.75rem,env(safe-area-inset-bottom))] z-40 rounded-full bg-neutral-950/95 px-2 shadow-lg ring-1 ring-white/10 backdrop-blur transition-transform duration-200 motion-reduce:transition-none md:hidden ${
          hidden ? 'translate-y-[calc(100%+1.5rem)]' : 'translate-y-0'
        }`}
      >
        <ul className="flex items-stretch">
          <li className="flex flex-1">
            <Link
              to="/"
              onClick={() => track('home')}
              className={itemClass('home')}
            >
              <Home className="size-5" aria-hidden="true" />
              Home
            </Link>
          </li>
          <li className="flex flex-1">
            <button
              type="button"
              onClick={() => {
                track('shop')
                setShopOpen(true)
              }}
              className={itemClass('shop')}
            >
              <Store className="size-5" aria-hidden="true" />
              Shop
            </button>
          </li>
          <li className="flex flex-1">
            <button
              type="button"
              onClick={() => {
                track('search')
                setSearchOpen(true)
              }}
              className={itemClass('search')}
            >
              <Search className="size-5" aria-hidden="true" />
              Search
            </button>
          </li>
          <li className="flex flex-1">
            <Link
              to="/cart"
              onClick={() => track('cart')}
              className={`relative ${itemClass('cart')}`}
              aria-label={`Cart, ${itemCount} item${itemCount === 1 ? '' : 's'}`}
            >
              <span className="relative">
                <ShoppingBag className="size-5" aria-hidden="true" />
                {itemCount > 0 && (
                  <span className="absolute -right-2.5 -top-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-brand px-1 text-[10px] font-semibold text-white">
                    {itemCount}
                  </span>
                )}
              </span>
              Cart
            </Link>
          </li>
          <li className="flex flex-1">
            <Link
              to="/account"
              onClick={() => track('account')}
              className={itemClass('account')}
            >
              <User className="size-5" aria-hidden="true" />
              Account
            </Link>
          </li>
        </ul>
      </nav>

      {shopOpen && (
        <div
          className="fixed inset-0 z-50 md:hidden"
          role="dialog"
          aria-label="Shop"
        >
          <div
            className="absolute inset-0 bg-black/50"
            onClick={() => setShopOpen(false)}
            aria-hidden="true"
          />
          <div className="absolute inset-x-0 bottom-0 rounded-t-2xl bg-white p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] dark:bg-neutral-950">
            <div className="mb-4 flex items-center justify-between">
              <p className="text-base font-semibold">Shop</p>
              <button
                type="button"
                onClick={() => setShopOpen(false)}
                aria-label="Close"
                className="text-neutral-500"
              >
                <X className="size-5" />
              </button>
            </div>
            <Link
              to="/products"
              search={{ sort: 'stock_desc', page: 1 }}
              className="mb-4 block rounded-lg bg-neutral-900 px-4 py-3 text-center text-sm font-semibold text-white dark:bg-white dark:text-neutral-900"
            >
              Shop all products
            </Link>
            {brand === 'spades' && (
              <div className="flex flex-wrap gap-2">
                {SPADES_CHIPS.map((chip) => (
                  <Link
                    key={chip.slug}
                    to="/collections/$slug"
                    params={{ slug: chip.slug }}
                    className="rounded-full border border-neutral-300 px-3.5 py-2 text-sm dark:border-neutral-700"
                  >
                    {chip.label}
                  </Link>
                ))}
              </div>
            )}
            <Link
              to="/collections"
              className="mt-4 block text-center text-sm text-neutral-500 underline dark:text-neutral-400"
            >
              All collections
            </Link>
          </div>
        </div>
      )}

      <SearchOverlay
        open={searchOpen}
        onClose={() => setSearchOpen(false)}
        brand={brand}
        fullscreen
        source="bottom_nav"
      />
    </>
  )
}
