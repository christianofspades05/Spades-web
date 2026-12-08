import { useEffect, useState } from 'react'

/**
 * Storefront UX feature flags (Dec 2026 checkout/nav experiment).
 *
 * On for everyone since GO_LIVE (the owner asked for them live right away
 * on Dec 8, 2026 instead of waiting for Dec 17). The before/after funnel
 * comparison uses GO_LIVE as the cut-over. Before that date, staff could
 * preview on their own browser only:
 *   ?ff=all                      turn every flag on (saved in a cookie)
 *   ?ff=checkout_stepper,promo_link   turn on just these
 *   ?ff=off                      clear the preview
 * Preview lives in a cookie read client-side only, so it never touches the
 * server-rendered/cached HTML other shoppers get.
 */
export const FEATURE_FLAGS = [
  'ff_checkout_stepper',
  'ff_promo_link',
  'ff_bottom_nav',
] as const
export type FeatureFlag = (typeof FEATURE_FLAGS)[number]
export type FeatureFlags = Record<FeatureFlag, boolean>

/** 2026-12-08 00:00 Asia/Manila (UTC+8). */
export const GO_LIVE_MS = Date.UTC(2026, 11, 7, 16, 0, 0)

const PREVIEW_COOKIE = 'ff_preview'
const PREVIEW_MAX_AGE_SECONDS = 30 * 24 * 60 * 60

export function flagsAt(
  nowMs: number,
  preview: readonly string[] = [],
): FeatureFlags {
  const live = nowMs >= GO_LIVE_MS
  const all = preview.includes('all')
  return Object.fromEntries(
    FEATURE_FLAGS.map((flag) => [
      flag,
      live || all || preview.includes(flag) || preview.includes(flag.slice(3)),
    ]),
  ) as FeatureFlags
}

/** Parses `?ff=` into the preview list, or null when the param is absent.
 *  Returns [] for `off`. */
export function parsePreviewParam(value: string | null): string[] | null {
  if (value === null) return null
  const parts = value
    .split(',')
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean)
  if (parts.length === 0 || parts.includes('off')) return []
  return parts
}

function readPreviewCookie(): string[] {
  try {
    const match = document.cookie
      .split('; ')
      .find((c) => c.startsWith(`${PREVIEW_COOKIE}=`))
    if (!match) return []
    return decodeURIComponent(match.slice(PREVIEW_COOKIE.length + 1))
      .split(',')
      .filter(Boolean)
  } catch {
    return []
  }
}

function writePreviewCookie(preview: string[]) {
  try {
    document.cookie =
      preview.length === 0
        ? `${PREVIEW_COOKIE}=; path=/; max-age=0; samesite=lax`
        : `${PREVIEW_COOKIE}=${encodeURIComponent(preview.join(','))}; path=/; max-age=${PREVIEW_MAX_AGE_SECONDS}; samesite=lax`
  } catch {
    // Blocked cookies: preview just won't stick.
  }
}

const listeners = new Set<() => void>()
let previewApplied = false

/** Reads `?ff=` once per page load and stores/clears the preview cookie. */
function applyPreviewParamOnce() {
  if (previewApplied) return
  previewApplied = true
  try {
    const parsed = parsePreviewParam(
      new URLSearchParams(window.location.search).get('ff'),
    )
    if (parsed !== null) writePreviewCookie(parsed)
  } catch {
    // ignore
  }
}

/**
 * Current flags. Server render and the first client render use the date
 * only (identical on both, so no hydration mismatch); a staff preview
 * cookie is layered on after mount.
 */
export function useFeatureFlags(): FeatureFlags {
  const [flags, setFlags] = useState<FeatureFlags>(() => flagsAt(Date.now()))
  useEffect(() => {
    applyPreviewParamOnce()
    const update = () => setFlags(flagsAt(Date.now(), readPreviewCookie()))
    update()
    listeners.add(update)
    return () => {
      listeners.delete(update)
    }
  }, [])
  return flags
}

/** The active flags, for analytics metadata (before/after comparison). */
export function activeFlagNames(flags: FeatureFlags): FeatureFlag[] {
  return FEATURE_FLAGS.filter((flag) => flags[flag])
}

/**
 * Inline <head> script: saves `?ff=` (staff preview) and `?code=` (promo
 * link) into cookies before the app hydrates, since the URL's query can be
 * rewritten during the first client navigation. Same cookie names and
 * lifetimes as readPreviewCookie / PromoCode.tsx.
 */
export const URL_PARAM_CAPTURE_SCRIPT = `(function(){try{var p=new URLSearchParams(location.search);var f=p.get('ff');if(f!==null){var v=f.split(',').map(function(s){return s.trim().toLowerCase()}).filter(Boolean);if(!v.length||v.indexOf('off')>=0){document.cookie='ff_preview=; path=/; max-age=0; samesite=lax'}else{document.cookie='ff_preview='+encodeURIComponent(v.join(','))+'; path=/; max-age=${PREVIEW_MAX_AGE_SECONDS}; samesite=lax'}}var c=(p.get('code')||'').trim().toUpperCase();if(/^[A-Z0-9_-]{2,40}$/.test(c)){document.cookie='promo_code='+encodeURIComponent(c)+'; path=/; max-age=${7 * 24 * 60 * 60}; samesite=lax'}}catch(e){}})();`
