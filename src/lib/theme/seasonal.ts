/**
 * Seasonal storefront theme (Christmas). Client-safe: no server imports.
 *
 * How it stays CDN-cache friendly:
 * - The settings (mode, schedule, cutoff, texts) come from the root loader
 *   and are the same for every visitor, so cached HTML is shared.
 * - Everything seasonal is always server-rendered but hidden by CSS.
 * - An inline <head> script (buildSeasonalBootScript) decides in the
 *   visitor's browser, before first paint, whether the season is live
 *   *right now* and sets attributes on <html>:
 *     data-season="christmas"   season is live (announcement, ornament,
 *                               gift link, snow, gift checkbox)
 *     data-xmas-cutoff="passed" the delivery cutoff has passed
 *     data-no-palette           this page keeps the default colors
 *                               (checkout — see styles.css)
 *   The Christmas colors themselves also need the `dark` class (the
 *   default Spades look); a visitor who picked light mode keeps it.
 * - So the theme starts and ends exactly on schedule even from a cached
 *   page, and an admin change shows up at the next cache revalidation.
 *
 * Staff preview: add ?theme_preview=christmas to any page (kept for the
 * browser tab's session). ?theme_preview=default forces the normal look;
 * ?theme_preview=off clears the preview.
 */

export const SEASONAL_THEME_MODES = [
  'default',
  'christmas',
  'scheduled',
] as const
export type SeasonalThemeMode = (typeof SEASONAL_THEME_MODES)[number]

export type ActiveTheme = 'christmas' | 'default'

export const SEASONAL_TIME_ZONE = 'Asia/Manila'

/** What the storefront needs, as sent by the root loader. */
export interface SeasonalThemeConfig {
  mode: SeasonalThemeMode
  startMs: number | null
  endMs: number | null
  cutoffMs: number | null
  announcementEnabled: boolean
  announcementText: string
  announcementAfterText: string
  snowEnabled: boolean
  giftSectionTitle: string
  giftCollectionSlug: string | null
}

export const THEME_PREVIEW_PARAM = 'theme_preview'
const THEME_PREVIEW_STORAGE_KEY = 'theme_preview'

/** Paths that keep the default colors even while the season is live.
 *  Checkout has red error/discount text that can't sit on pine green, so
 *  it stays in the regular dark look (announcement bar etc. still show). */
export function isNoPalettePath(pathname: string): boolean {
  return pathname === '/checkout' || pathname.startsWith('/checkout/')
}

/** Whether the Christmas theme is live at `nowMs` per the admin settings. */
export function resolveActiveTheme(
  config: Pick<SeasonalThemeConfig, 'mode' | 'startMs' | 'endMs'> | null,
  nowMs: number,
): ActiveTheme {
  if (!config) return 'default'
  if (config.mode === 'christmas') return 'christmas'
  if (config.mode === 'scheduled') {
    if (config.startMs == null || config.endMs == null) return 'default'
    return nowMs >= config.startMs && nowMs <= config.endMs
      ? 'christmas'
      : 'default'
  }
  return 'default'
}

/** "Dec 18" — the cutoff as shown in the announcement bar, in Manila time
 *  (same output on server and browser, so hydration matches). */
export function formatCutoffLabel(cutoffMs: number): string {
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: SEASONAL_TIME_ZONE,
  }).format(new Date(cutoffMs))
}

/** Splits an announcement around its {date} placeholder so the date can be
 *  rendered bold. Text with no placeholder comes back as one part. */
export function splitOnDatePlaceholder(text: string): string[] {
  return text.split('{date}')
}

function bootPayload(config: SeasonalThemeConfig | null) {
  if (!config) return null
  return {
    m: config.mode,
    s: config.startMs,
    e: config.endMs,
    c: config.cutoffMs,
  }
}

/**
 * Inline <head> script. Must stay logically identical to
 * applySeasonalAttributes below (seasonal.test.ts runs both against the
 * same cases).
 */
export function buildSeasonalBootScript(
  config: SeasonalThemeConfig | null,
): string {
  const cfg = JSON.stringify(bootPayload(config))
  return `(function(){try{var d=document.documentElement,c=${cfg},n=Date.now(),p=null;try{var q=new URLSearchParams(location.search).get('${THEME_PREVIEW_PARAM}');if(q==='off'){sessionStorage.removeItem('${THEME_PREVIEW_STORAGE_KEY}')}else if(q==='christmas'||q==='default'){sessionStorage.setItem('${THEME_PREVIEW_STORAGE_KEY}',q)}p=sessionStorage.getItem('${THEME_PREVIEW_STORAGE_KEY}')}catch(x){}var on=false;if(p==='christmas'){on=true}else if(p!=='default'&&c){if(c.m==='christmas'){on=true}else if(c.m==='scheduled'&&c.s!=null&&c.e!=null){on=n>=c.s&&n<=c.e}}var t=on?'christmas':'default';window.__seasonTheme=t;if(on){d.setAttribute('data-season','christmas');d.classList.add('dark')}else{d.removeAttribute('data-season')}if(on&&c&&c.c!=null&&n>c.c){d.setAttribute('data-xmas-cutoff','passed')}else{d.removeAttribute('data-xmas-cutoff')}var pa=location.pathname;if(pa==='/checkout'||pa.indexOf('/checkout/')===0){d.setAttribute('data-no-palette','')}else{d.removeAttribute('data-no-palette')}}catch(e){}})();`
}

declare global {
  interface Window {
    /** Set by the boot script: the theme this page load is showing. */
    __seasonTheme?: ActiveTheme
  }
}

function readPreview(search: string): ActiveTheme | null {
  try {
    const q = new URLSearchParams(search).get(THEME_PREVIEW_PARAM)
    if (q === 'off') sessionStorage.removeItem(THEME_PREVIEW_STORAGE_KEY)
    else if (q === 'christmas' || q === 'default')
      sessionStorage.setItem(THEME_PREVIEW_STORAGE_KEY, q)
    const stored = sessionStorage.getItem(THEME_PREVIEW_STORAGE_KEY)
    return stored === 'christmas' || stored === 'default' ? stored : null
  } catch {
    return null
  }
}

/**
 * Same decision as the boot script, from React: re-applies the <html>
 * attributes after hydration (React owns <html> and can drop attributes it
 * didn't render, e.g. after a hydration error) and on every client-side
 * navigation (checkout in/out). `enabled` false (admin, creator portal)
 * clears them.
 */
export function applySeasonalAttributes(
  config: SeasonalThemeConfig | null,
  { enabled, nowMs = Date.now() }: { enabled: boolean; nowMs?: number },
): ActiveTheme {
  const d = document.documentElement
  const preview = enabled ? readPreview(window.location.search) : null
  const theme: ActiveTheme = !enabled
    ? 'default'
    : (preview ?? resolveActiveTheme(config, nowMs))
  window.__seasonTheme = theme
  const on = theme === 'christmas'
  // In season everyone gets the dark Christmas look, even visitors who chose
  // light mode (their choice stays saved and returns after the season).
  if (on) {
    d.setAttribute('data-season', 'christmas')
    d.classList.add('dark')
  } else d.removeAttribute('data-season')
  if (on && config?.cutoffMs != null && nowMs > config.cutoffMs)
    d.setAttribute('data-xmas-cutoff', 'passed')
  else d.removeAttribute('data-xmas-cutoff')
  if (isNoPalettePath(window.location.pathname))
    d.setAttribute('data-no-palette', '')
  else d.removeAttribute('data-no-palette')
  return theme
}

/** The theme this page load is showing (from the boot script), for
 *  client-side code. Server render always says 'default'. */
export function currentPageTheme(): ActiveTheme {
  if (typeof window === 'undefined') return 'default'
  return window.__seasonTheme === 'christmas' ? 'christmas' : 'default'
}

/** Text added to the order notes when the shopper ticks "This is a gift". */
export const GIFT_ORDER_NOTE =
  '🎁 GIFT ORDER — please leave the price off the packing slip.'

/** Order notes with the gift line in front, kept within the notes limit
 *  (checkoutContactSchema's orderNotes max). */
export function withGiftNote(
  notes: string | undefined,
  isGift: boolean,
  maxLength = 500,
): string | undefined {
  if (!isGift) return notes
  const rest = (notes ?? '').trim()
  if (!rest) return GIFT_ORDER_NOTE
  const combined = `${GIFT_ORDER_NOTE}\n${rest}`
  return combined.slice(0, maxLength)
}
