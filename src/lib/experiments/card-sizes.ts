import { useEffect, useState, useSyncExternalStore } from 'react'
import { MY_SIZE_OPTIONS, isMySize } from '#/lib/storefront/card-sizes'
import type { MySize } from '#/lib/storefront/card-sizes'

/**
 * Available sizes on product cards (was an A/B test, now on for everyone
 * via CARD_SIZES_FOR_EVERYONE) + "My size" filter
 * (ff_card_sizes).
 *
 * - Started Dec 9, 2026 00:00 Manila, planned to run 14 days (to Dec 23).
 *   It keeps running after that until someone picks a winner.
 * - Each visitor gets A (current cards) or B (sizes + My size filter),
 *   50/50, saved in the `ab_cs` cookie for a year.
 * - The group is decided by an inline <head> script before the page
 *   paints (sets <html data-ab-cs="A|B">), and the B-only UI is shown by
 *   CSS on that attribute. The server-rendered HTML is identical for
 *   everyone, so the CDN cache stays shared and nothing jumps on load.
 * - Kill switch: storefront_experiments.is_killed for 'card_sizes' (admin
 *   A/B page). Everyone sees A; nothing is tagged while it's killed.
 * - Staff preview (only while not killed): ?ff=card_sizes (or ?ff=all) forces B on
 *   your own browser; ?ff=off clears it.
 */

/** Dec 12, 2026: the owner chose to show sizes to everyone, ending the
 *  50/50 split. While true (and not killed) every visitor gets B, no new
 *  `ab_cs` cookies are set, and nothing is tagged with a group any more.
 *  The kill switch still turns sizes off for everyone. */
export const CARD_SIZES_FOR_EVERYONE = true

export const CARD_SIZES_EXPERIMENT_KEY = 'card_sizes'
export const AB_CARD_SIZES_COOKIE = 'ab_cs'
export const MY_SIZE_STORAGE_KEY = 'spades_my_size'

/** 2026-12-09 00:00 Asia/Manila (UTC+8). Was Dec 17; the owner asked
 *  for it on right away on Dec 9. */
export const CARD_SIZES_LAUNCH_MS = Date.UTC(2026, 11, 8, 16, 0, 0)
export const CARD_SIZES_PLANNED_DAYS = 14
export const CARD_SIZES_PLANNED_END_MS =
  CARD_SIZES_LAUNCH_MS + CARD_SIZES_PLANNED_DAYS * 24 * 60 * 60 * 1000

const COOKIE_MAX_AGE_SECONDS = 365 * 24 * 60 * 60

export type AbVariant = 'A' | 'B'

export function isAbVariant(value: unknown): value is AbVariant {
  return value === 'A' || value === 'B'
}

/** Reads one cookie from a raw Cookie header. */
export function readCookie(
  cookieHeader: string | null | undefined,
  name: string,
): string | null {
  if (!cookieHeader) return null
  for (const part of cookieHeader.split(';')) {
    const [k, ...rest] = part.trim().split('=')
    if (k === name) return decodeURIComponent(rest.join('='))
  }
  return null
}

/** The group to record on events/orders, or null when the test isn't
 *  running for this visitor (before launch, killed, or no cookie yet). */
export function recordedAbVariant(
  cookieHeader: string | null | undefined,
  { killed, nowMs }: { killed: boolean; nowMs: number },
): AbVariant | null {
  if (CARD_SIZES_FOR_EVERYONE) return null
  if (killed || nowMs < CARD_SIZES_LAUNCH_MS) return null
  const value = readCookie(cookieHeader, AB_CARD_SIZES_COOKIE)
  return isAbVariant(value) ? value : null
}

/**
 * Inline <head> script. Runs before first paint: assigns/reads the group,
 * sets <html data-ab-cs>, and (B only) restores the saved My size as
 * <html data-my-size> so the grid is filtered by CSS from the first frame.
 * `killed` comes from the server (root loader).
 */
export function buildCardSizesBootScript(killed: boolean): string {
  const sizes = JSON.stringify(MY_SIZE_OPTIONS)
  return `(function(){try{var d=document.documentElement,c=document.cookie,v='A';function g(n){var m=c.split('; ').filter(function(x){return x.indexOf(n+'=')===0})[0];return m?decodeURIComponent(m.slice(n.length+1)):null}var pv=(g('ff_preview')||'').split(',');if(${killed ? 'false' : 'true'}&&${CARD_SIZES_FOR_EVERYONE ? 'true' : 'false'})v='B';else if(${killed ? 'false' : 'true'}&&Date.now()>=${CARD_SIZES_LAUNCH_MS}){var a=g('${AB_CARD_SIZES_COOKIE}');if(a!=='A'&&a!=='B'){a=Math.random()<0.5?'A':'B';document.cookie='${AB_CARD_SIZES_COOKIE}='+a+'; path=/; max-age=${COOKIE_MAX_AGE_SECONDS}; samesite=lax'}v=a}if(${killed ? 'false' : 'true'}&&(pv.indexOf('all')>=0||pv.indexOf('card_sizes')>=0))v='B';window.__abCs=v;d.setAttribute('data-ab-cs',v);if(v==='B'){var s=localStorage.getItem('${MY_SIZE_STORAGE_KEY}');if(${sizes}.indexOf(s)>=0)d.setAttribute('data-my-size',s)}}catch(e){}})();`
}

// The CSS that shows the B-only UI and applies the My size filter lives in
// src/styles.css ("card-sizes A/B test"). Grid items carry
// data-card-sizes="S M L"; products with no sizes at all (accessories)
// carry no attribute and are never hidden.

// --- client state -----------------------------------------------------------

declare global {
  interface Window {
    /** Set by the boot script: this page's effective group. */
    __abCs?: AbVariant
  }
}

/** The effective group for this page load (from the boot script). */
function bootVariant(): AbVariant {
  if (typeof window === 'undefined') return 'A'
  return isAbVariant(window.__abCs) ? window.__abCs : 'A'
}

/**
 * Puts <html data-ab-cs> / data-my-size back if React's hydration (or a
 * client-side re-render after a hydration error) removed them — React
 * owns <html> and drops attributes it didn't render. Call once after
 * mount from the root layout.
 */
export function syncCardSizesAttributes() {
  try {
    const d = document.documentElement
    const variant = bootVariant()
    d.setAttribute('data-ab-cs', variant)
    const saved =
      variant === 'B' ? window.localStorage.getItem(MY_SIZE_STORAGE_KEY) : null
    if (isMySize(saved)) d.setAttribute('data-my-size', saved)
    else d.removeAttribute('data-my-size')
  } catch {
    // ignore
  }
  listeners.forEach((l) => l())
}

function readHtmlAttr(name: string): string | null {
  return typeof document === 'undefined'
    ? null
    : document.documentElement.getAttribute(name)
}

const listeners = new Set<() => void>()
function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** This visitor's group. Always 'A' on the server and the first client
 *  render (so hydration matches), then the real group after mount. */
export function useCardSizesVariant(): AbVariant {
  const [variant, setVariant] = useState<AbVariant>('A')
  useEffect(() => {
    setVariant(bootVariant())
  }, [])
  return variant
}

function getMySizeSnapshot(): MySize | null {
  const v = readHtmlAttr('data-my-size')
  return isMySize(v) ? v : null
}

/** The saved My size (B only), shared across every component on the page. */
export function useMySize(): MySize | null {
  return useSyncExternalStore(subscribe, getMySizeSnapshot, () => null)
}

export function setMySize(size: MySize | null) {
  try {
    if (size) {
      window.localStorage.setItem(MY_SIZE_STORAGE_KEY, size)
      document.documentElement.setAttribute('data-my-size', size)
    } else {
      window.localStorage.removeItem(MY_SIZE_STORAGE_KEY)
      document.documentElement.removeAttribute('data-my-size')
    }
  } catch {
    // Storage blocked: the filter still applies on this page.
    if (size) document.documentElement.setAttribute('data-my-size', size)
    else document.documentElement.removeAttribute('data-my-size')
  }
  listeners.forEach((l) => l())
}
