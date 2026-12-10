import { useEffect, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { Menu, Search, ShoppingBag, User, X } from 'lucide-react'
import { useCart } from '#/lib/cart/CartContext'
import { useLanguage } from '#/lib/i18n/LanguageContext'
import type { Translations } from '#/lib/i18n/translations'
import { ThemeToggle } from '#/components/storefront/ThemeToggle'
import { CurrencySelector } from '#/components/storefront/CurrencySelector'
import { LanguageSelector } from '#/components/storefront/LanguageSelector'
import { SearchOverlay } from '#/components/storefront/SearchOverlay'
import { getCrossBrandLinks } from '#/server/storefront/domain'
import type { StorefrontScope } from '#/server/storefront/domain'
import type { StorefrontBannerMessage } from '#/server/storefront/banner'
import { formatCutoffLabel, splitOnDatePlaceholder } from '#/lib/theme/seasonal'
import type { SeasonalThemeConfig } from '#/lib/theme/seasonal'
import { Snowflake } from '#/components/storefront/Snowflake'

interface HeaderProps {
  scope: StorefrontScope
  banner: StorefrontBannerMessage[]
  seasonalTheme: SeasonalThemeConfig | null
}

/** How long each banner shows before crossfading to the next, when a brand
 *  has more than one active. */
const BANNER_ROTATE_MS = 4000
/** Must match the `duration-*` class below the fade is applied with. */
const BANNER_FADE_MS = 300

// Spades is the flagship brand with its own content pages; Ysrael/Aspire
// 365 are collection-scoped sub-brands with no About/Reviews/Contact copy
// of their own yet, so their header only needs a way home plus the
// cross-brand "Shop X" links appended below.
const FULL_NAV_LINKS = [
  { to: '/', labelKey: 'homeStore' },
  { to: '/about', labelKey: 'aboutUs' },
  { to: '/events', labelKey: 'events' },
  { to: '/reviews', labelKey: 'reviews' },
  { to: '/contact', labelKey: 'contactUs' },
] as const satisfies { to: string; labelKey: keyof Translations['nav'] }[]

const MINIMAL_NAV_LINKS = [
  { to: '/', labelKey: 'homeStore' },
] as const satisfies { to: string; labelKey: keyof Translations['nav'] }[]

export function Header({ scope, banner, seasonalTheme }: HeaderProps) {
  const { itemCount } = useCart()
  const { t, language } = useLanguage()
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const navLinks =
    scope.collectionSlug === null ? FULL_NAV_LINKS : MINIMAL_NAV_LINKS
  const crossBrandLinks = getCrossBrandLinks(scope.brand)
  const bannerTexts = banner
    .map(
      (message) =>
        (language === 'ja'
          ? message.textJa
          : language === 'ko'
            ? message.textKo
            : language === 'zh'
              ? message.textZh
              : null) || message.text,
    )
    .filter((text) => text.trim() !== '')

  const [bannerIndex, setBannerIndex] = useState(0)
  const [bannerFading, setBannerFading] = useState(false)
  useEffect(() => {
    if (bannerTexts.length <= 1) return
    const id = setInterval(() => {
      setBannerFading(true)
      setTimeout(() => {
        setBannerIndex((i) => (i + 1) % bannerTexts.length)
        setBannerFading(false)
      }, BANNER_FADE_MS)
    }, BANNER_ROTATE_MS)
    return () => clearInterval(id)
    // Only the count should restart the rotation timer — a language switch
    // changing which strings are non-empty shouldn't reset the interval.
  }, [bannerTexts.length])

  // Christmas announcement: always rendered when enabled, shown by CSS
  // only while the season is live (html[data-season]); it takes the
  // regular promo bar's place then, so the header height doesn't change
  // when a promo bar is active. Before/after-cutoff texts are both in the
  // HTML and CSS picks one (html[data-xmas-cutoff]).
  const showSeasonalAnnouncement = Boolean(seasonalTheme?.announcementEnabled)
  const cutoffLabel =
    seasonalTheme?.cutoffMs != null
      ? formatCutoffLabel(seasonalTheme.cutoffMs)
      : null

  return (
    <header>
      {showSeasonalAnnouncement && seasonalTheme && (
        <div
          className={`xmas-only bg-brand px-4 py-2 text-center text-[11px] font-semibold tracking-wider sm:text-xs ${scope.promoBannerTextClassName}`}
          role="status"
        >
          <SeasonalAnnouncementText
            className="xmas-before-cutoff"
            text={seasonalTheme.announcementText}
            dateLabel={cutoffLabel}
          />
          {cutoffLabel && (
            <SeasonalAnnouncementText
              className="xmas-after-cutoff"
              text={seasonalTheme.announcementAfterText}
              dateLabel={cutoffLabel}
            />
          )}
        </div>
      )}
      {bannerTexts.length > 0 && (
        <div
          className={`bg-brand px-4 py-2 text-center text-[11px] font-semibold uppercase tracking-wider sm:text-xs ${scope.promoBannerTextClassName} ${showSeasonalAnnouncement ? 'xmas-replaced' : ''}`}
        >
          <span
            className={`inline-block transition-opacity duration-300 ${bannerFading ? 'opacity-0' : 'opacity-100'}`}
          >
            {bannerTexts[bannerIndex % bannerTexts.length]}
          </span>
        </div>
      )}
      <div className="sf-header-bar border-b border-neutral-200 bg-white dark:border-neutral-800 dark:bg-neutral-950">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-6 py-4">
          <div className="flex shrink-0 items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileMenuOpen((v) => !v)}
              aria-label={
                mobileMenuOpen ? t.header.closeMenu : t.header.openMenu
              }
              className="text-neutral-600 hover:text-neutral-950 lg:hidden dark:text-neutral-400 dark:hover:text-white"
            >
              {mobileMenuOpen ? (
                <X className="h-5 w-5" />
              ) : (
                <Menu className="h-5 w-5" />
              )}
            </button>
            <Link to="/" className="relative flex shrink-0 items-center">
              <img
                src={scope.logoLight}
                alt={scope.name}
                className="h-6 w-auto shrink-0 dark:hidden sm:h-7 lg:h-9"
              />
              <img
                src={scope.logoDark}
                alt={scope.name}
                className="sf-logo-dark hidden h-6 w-auto shrink-0 dark:block sm:h-7 lg:h-9"
                // Christmas theme paints the logo red through a mask of
                // this same image (styles.css .sf-logo-dark).
                style={
                  {
                    '--sf-logo-mask': `url(${scope.logoDark})`,
                  } as React.CSSProperties
                }
              />
              {seasonalTheme && <SnowflakeOrnament />}
            </Link>
          </div>
          <nav className="hidden items-center gap-5 text-xs font-medium uppercase tracking-wide lg:flex lg:gap-6">
            {navLinks.map((link) => (
              <Link
                key={link.to}
                to={link.to}
                className="text-neutral-600 hover:text-neutral-950 dark:text-neutral-400 dark:hover:text-white"
                activeProps={{
                  className: 'text-neutral-950 dark:text-white',
                }}
              >
                {t.nav[link.labelKey]}
              </Link>
            ))}
            {crossBrandLinks.map((link) => (
              <a
                key={link.brand}
                href={link.url}
                className="text-neutral-600 hover:text-neutral-950 dark:text-neutral-400 dark:hover:text-white"
              >
                {link.label}
              </a>
            ))}
          </nav>
          <div className="flex shrink-0 items-center gap-3 sm:gap-5">
            <button
              type="button"
              onClick={() => setSearchOpen(true)}
              className="text-neutral-600 hover:text-neutral-950 dark:text-neutral-400 dark:hover:text-white"
              aria-label={t.header.searchAriaLabel}
            >
              <Search className="h-5 w-5" />
            </button>
            <Link
              to="/account"
              className="text-neutral-600 hover:text-neutral-950 dark:text-neutral-400 dark:hover:text-white"
              aria-label={t.header.accountAriaLabel}
            >
              <User className="h-5 w-5" />
            </Link>
            <Link
              to="/cart"
              className="relative text-neutral-600 hover:text-neutral-950 dark:text-neutral-400 dark:hover:text-white"
              aria-label={t.header.cartAriaLabel}
            >
              <ShoppingBag className="h-5 w-5" />
              {itemCount > 0 && (
                <span className="absolute -right-2 -top-2 flex h-4 min-w-4 items-center justify-center rounded-full bg-brand px-1 text-[10px] font-semibold text-white">
                  {itemCount}
                </span>
              )}
            </Link>
            <LanguageSelector />
            <CurrencySelector />
            <ThemeToggle />
          </div>
        </div>

        {mobileMenuOpen && (
          <nav className="flex flex-col gap-1 border-t border-neutral-200 px-6 py-3 text-sm font-medium uppercase tracking-wide lg:hidden dark:border-neutral-800">
            {navLinks.map((link) => (
              <Link
                key={link.to}
                to={link.to}
                onClick={() => setMobileMenuOpen(false)}
                className="rounded-md px-2 py-2.5 text-neutral-600 hover:bg-neutral-50 hover:text-neutral-950 dark:text-neutral-400 dark:hover:bg-neutral-900 dark:hover:text-white"
                activeProps={{
                  className: 'text-neutral-950 dark:text-white',
                }}
              >
                {t.nav[link.labelKey]}
              </Link>
            ))}
            {crossBrandLinks.map((link) => (
              <a
                key={link.brand}
                href={link.url}
                onClick={() => setMobileMenuOpen(false)}
                className="rounded-md px-2 py-2.5 text-neutral-600 hover:bg-neutral-50 hover:text-neutral-950 dark:text-neutral-400 dark:hover:bg-neutral-900 dark:hover:text-white"
              >
                {link.label}
              </a>
            ))}
          </nav>
        )}
      </div>
      <SearchOverlay
        open={searchOpen}
        onClose={() => setSearchOpen(false)}
        brand={scope.brand}
      />
    </header>
  )
}

function SeasonalAnnouncementText({
  className,
  text,
  dateLabel,
}: {
  className: string
  text: string
  dateLabel: string | null
}) {
  const parts = splitOnDatePlaceholder(text)
  return (
    <span className={className}>
      {parts.map((part, index) => (
        <span key={index}>
          {part}
          {index < parts.length - 1 && <strong>{dateLabel ?? ''}</strong>}
        </span>
      ))}
    </span>
  )
}

/** Small gold snowflake tucked on the logo's top-right corner while the
 *  season is live. Absolutely positioned (no layout shift), decorative. */
function SnowflakeOrnament() {
  return (
    <Snowflake className="xmas-only pointer-events-none absolute -top-2 right-0 h-3 w-3 text-[#b8901f] dark:text-[#d4af37] lg:-top-2 lg:-right-2.5 lg:h-4 lg:w-4" />
  )
}
