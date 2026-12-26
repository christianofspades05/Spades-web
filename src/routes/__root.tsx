import { useEffect } from 'react'
import {
  HeadContent,
  Link,
  Scripts,
  createRootRoute,
  useRouterState,
} from '@tanstack/react-router'

import { Header } from '#/components/storefront/Header'
import { Footer } from '#/components/storefront/Footer'
import { MaintenancePage } from '#/components/storefront/MaintenancePage'
import { LanguagePopup } from '#/components/storefront/LanguagePopup'
import { CurrencySuggestionBanner } from '#/components/storefront/CurrencySuggestionBanner'
import { EmailCapturePopup } from '#/components/storefront/EmailCapturePopup'
import { NearbyEventPopup } from '#/components/storefront/NearbyEventPopup'
import { VisitTracker } from '#/components/storefront/VisitTracker'
import {
  FacebookPixelPageView,
  FbclidCapture,
} from '#/components/storefront/FacebookPixel'
import { buildPixelBootstrapScript } from '#/lib/analytics/facebook-pixel'
import { CartProvider } from '#/lib/cart/CartContext'
import { QuickAddProvider } from '#/components/storefront/QuickAdd'
import { ThemeProvider } from '#/lib/theme/ThemeProvider'
import { CurrencyProvider } from '#/lib/currency/CurrencyContext'
import { LanguageProvider } from '#/lib/i18n/LanguageContext'
import {
  getRootLoaderDataCached,
  rememberRootLoaderData,
} from '#/lib/utils/root-loader-cache'
import appCss from '../styles.css?url'
import { MobileTabBar } from '#/components/storefront/MobileTabBar'
import { URL_PARAM_CAPTURE_SCRIPT } from '#/lib/feature-flags'
import {
  buildCardSizesBootScript,
  syncCardSizesAttributes,
} from '#/lib/experiments/card-sizes'
import {
  applySeasonalAttributes,
  buildSeasonalBootScript,
} from '#/lib/theme/seasonal'
import { PromoCodeAutoApply } from '#/components/storefront/PromoCode'

/**
 * Runs before hydration so a returning visitor never sees a flash of the
 * wrong theme. Sets the class directly via the DOM (not React state) —
 * ThemeProvider's own state starts at 'light' on both server and client to
 * keep hydration consistent, then syncs to match whatever this already set.
 * An explicit stored preference always wins; otherwise falls back to the
 * current brand's own default (see StorefrontScope.defaultTheme) — e.g.
 * Aspire 365 defaults to dark for a first-time visitor.
 */
function buildNoFlashThemeScript(defaultTheme: 'light' | 'dark'): string {
  const fallback =
    defaultTheme === 'dark'
      ? "document.documentElement.classList.add('dark')"
      : ''
  return `try{var t=localStorage.getItem('theme');if(t==='dark'){document.documentElement.classList.add('dark')}else if(t!=='light'){${fallback}}}catch(e){}`
}

export const Route = createRootRoute({
  // Without this, both an unmatched path (e.g. a bot probing pre-migration
  // Shopify-era URLs like /products.json or /cart.js) and an explicit
  // `throw notFound()` from any route's loader (11 of them across storefront
  // and admin — see products/$slug.tsx, admin/orders/$orderId.tsx, etc.)
  // have nowhere to render, which crashes the SSR render as an unhandled
  // error and surfaces as a raw 500 instead of a clean 404 — confirmed live
  // via Vercel's runtime logs, ~1,000 of these over 7 days, almost all bots
  // hitting old Shopify-convention endpoints that don't exist in this app.
  notFoundComponent: NotFoundComponent,
  // A single createServerFn call instead of 7 separate ones (see
  // server/storefront/root-loader.ts for why that's a real reduction in
  // Vercel requests, not just code shape, and for the individual-fallback
  // behavior this preserves unchanged). Wrapped in a short client-side TTL
  // cache (lib/utils/root-loader-cache.ts) so a burst of client-side
  // navigations doesn't re-run this serverFn every single time — SSR is
  // unaffected, see that file's doc comment.
  beforeLoad: () => getRootLoaderDataCached(),
  head: ({ match }) => ({
    meta: [
      {
        charSet: 'utf-8',
      },
      {
        name: 'viewport',
        content: 'width=device-width, initial-scale=1',
      },
      {
        title: match.context.storefrontScope.title,
      },
    ],
    links: [
      {
        rel: 'stylesheet',
        href: appCss,
      },
      // Most product photos load straight from Shopify's CDN (see
      // lib/utils/image-optimize.ts) — open that connection early.
      { rel: 'preconnect', href: 'https://cdn.shopify.com' },
      {
        rel: 'icon',
        type: 'image/png',
        href: match.context.storefrontScope.faviconUrl,
      },
      // Spades has dedicated, properly-sized icon assets; Ysrael/Aspire 365
      // fall back to their logo file (see StorefrontScope.faviconUrl) until
      // they get their own square favicon/apple-touch-icon.
      ...(match.context.storefrontScope.brand === 'spades'
        ? [
            { rel: 'icon', href: '/favicon.ico' },
            {
              rel: 'apple-touch-icon',
              sizes: '180x180',
              href: '/apple-touch-icon.png',
            },
          ]
        : [
            {
              rel: 'apple-touch-icon',
              href: match.context.storefrontScope.faviconUrl,
            },
          ]),
      {
        rel: 'manifest',
        href: '/manifest.json',
      },
    ],
  }),
  shellComponent: RootDocument,
})

function RootDocument({ children }: { children: React.ReactNode }) {
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  const isAdminRoute = pathname.startsWith('/admin')
  // The creator portal is its own standalone login/dashboard (see
  // routes/creator.tsx) — same reasoning as admin: it needs its own chrome,
  // not the storefront nav stacked on top, and isn't gated by storefront
  // maintenance mode either.
  const isCreatorRoute = pathname.startsWith('/creator')
  const hideStorefrontChrome = isAdminRoute || isCreatorRoute
  const rootData = Route.useRouteContext()
  const {
    geoDefaultCurrency,
    geoCountry,
    storefrontScope,
    maintenanceMode,
    banner,
    emailCapturePopupEnabled,
    cardSizesKilled,
    seasonalTheme,
  } = rootData
  // Keeps the site up if a later refresh of this data fails.
  useEffect(() => rememberRootLoaderData(rootData), [rootData])
  const showMaintenance = !hideStorefrontChrome && maintenanceMode
  // Card-sizes A/B test: re-apply <html data-ab-cs> after hydration (React
  // owns <html> and can drop attributes the boot script set).
  useEffect(() => {
    if (!hideStorefrontChrome) syncCardSizesAttributes()
  }, [hideStorefrontChrome])
  // Seasonal theme: same idea — re-apply <html data-season> etc. after
  // hydration, and on every navigation (checkout keeps default colors;
  // admin/creator never get the theme).
  useEffect(() => {
    try {
      applySeasonalAttributes(seasonalTheme, {
        enabled: !hideStorefrontChrome,
      })
    } catch {
      // Cosmetic only.
    }
  }, [seasonalTheme, hideStorefrontChrome, pathname])
  const pixelBootstrapScript = buildPixelBootstrapScript(
    storefrontScope.fbPixelId,
  )
  // Admin is the one shared control panel across all three brands' domains
  // — it always stays Spades-branded, so the accent-color override below
  // (and the rest of storefrontScope) only applies to non-admin routes.
  const priceTextVars = storefrontScope.priceTextHex
    ? `--price-text-light:${storefrontScope.priceTextHex};--price-text-dark:${storefrontScope.priceTextDarkHex};`
    : ''
  const brandColorStyle = `:root{--color-brand:${storefrontScope.colorHex};--color-brand-dark:${storefrontScope.colorDarkHex};${priceTextVars}}`
  const noFlashThemeScript = buildNoFlashThemeScript(
    storefrontScope.defaultTheme,
  )

  return (
    <html lang="en">
      <head>
        {!hideStorefrontChrome && (
          <script dangerouslySetInnerHTML={{ __html: noFlashThemeScript }} />
        )}
        {!hideStorefrontChrome && (
          <script
            dangerouslySetInnerHTML={{ __html: URL_PARAM_CAPTURE_SCRIPT }}
          />
        )}
        {!hideStorefrontChrome && (
          <script
            dangerouslySetInnerHTML={{
              __html: buildCardSizesBootScript(cardSizesKilled),
            }}
          />
        )}
        {!hideStorefrontChrome && (
          <script
            dangerouslySetInnerHTML={{
              __html: buildSeasonalBootScript(seasonalTheme),
            }}
          />
        )}
        {!hideStorefrontChrome && (
          <style dangerouslySetInnerHTML={{ __html: brandColorStyle }} />
        )}
        {!hideStorefrontChrome && pixelBootstrapScript && (
          <script dangerouslySetInnerHTML={{ __html: pixelBootstrapScript }} />
        )}
        <HeadContent />
      </head>
      <body>
        {!hideStorefrontChrome && storefrontScope.fbPixelId && (
          <noscript>
            <img
              height="1"
              width="1"
              alt=""
              style={{ display: 'none' }}
              src={`https://www.facebook.com/tr?id=${storefrontScope.fbPixelId}&ev=PageView&noscript=1`}
            />
          </noscript>
        )}
        <VisitTracker brand={storefrontScope.brand} />
        <FacebookPixelPageView />
        <FbclidCapture />
        <ThemeProvider defaultTheme={storefrontScope.defaultTheme}>
          <LanguageProvider geoCountry={geoCountry}>
            <CurrencyProvider
              geoDefaultCurrency={geoDefaultCurrency}
              geoCountry={geoCountry}
            >
              <CartProvider>
                <QuickAddProvider>
                  {showMaintenance ? (
                    <MaintenancePage scope={storefrontScope} />
                  ) : (
                    <>
                      {!hideStorefrontChrome && (
                        <Header
                          scope={storefrontScope}
                          banner={banner}
                          seasonalTheme={seasonalTheme}
                        />
                      )}
                      {children}
                      {!hideStorefrontChrome && (
                        <Footer scope={storefrontScope} />
                      )}
                      {!hideStorefrontChrome && (
                        <MobileTabBar brand={storefrontScope.brand} />
                      )}
                      {!hideStorefrontChrome && (
                        <PromoCodeAutoApply brand={storefrontScope.brand} />
                      )}
                      {!hideStorefrontChrome && <LanguagePopup />}
                      {!hideStorefrontChrome && <CurrencySuggestionBanner />}
                      {!hideStorefrontChrome && (
                        <EmailCapturePopup enabled={emailCapturePopupEnabled} />
                      )}
                      {!hideStorefrontChrome &&
                        storefrontScope.brand === 'spades' && (
                          <NearbyEventPopup />
                        )}
                    </>
                  )}
                </QuickAddProvider>
              </CartProvider>
            </CurrencyProvider>
          </LanguageProvider>
        </ThemeProvider>
        <Scripts />
      </body>
    </html>
  )
}

/** Renders inside RootDocument's `{children}` slot (see above) — the
 *  storefront Header/Footer or admin chrome around it still render
 *  normally, only the page body differs. */
function NotFoundComponent() {
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  const isAdminRoute = pathname.startsWith('/admin')
  return (
    <div className="mx-auto flex min-h-[50vh] max-w-lg flex-col items-center justify-center px-6 py-16 text-center">
      <h1 className="text-2xl font-bold text-neutral-900 dark:text-white">
        Page not found
      </h1>
      <p className="mt-2 text-sm text-neutral-500 dark:text-neutral-400">
        The page you're looking for doesn't exist or may have been moved.
      </p>
      <Link
        to={isAdminRoute ? '/admin' : '/'}
        className="mt-6 inline-flex items-center justify-center rounded-md bg-neutral-900 px-5 py-2.5 text-sm font-medium text-white hover:bg-neutral-800 dark:bg-white dark:text-neutral-900 dark:hover:bg-neutral-100"
      >
        {isAdminRoute ? 'Back to admin' : 'Back to homepage'}
      </Link>
    </div>
  )
}
