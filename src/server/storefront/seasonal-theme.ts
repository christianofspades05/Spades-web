import { createServerOnlyFn } from '@tanstack/react-start'
import { getSupabaseServerClient } from '#/lib/supabase/server'
import {
  createSharedCache,
  DISPLAY_CONFIG_LOCAL_TTL_SECONDS,
} from '#/lib/utils/shared-cache'
import { resolveActiveTheme } from '#/lib/theme/seasonal'
import type { ActiveTheme, SeasonalThemeConfig } from '#/lib/theme/seasonal'
import type { STOREFRONT_BRANDS } from '#/lib/validation/admin/storefront-sections'

type Brand = (typeof STOREFRONT_BRANDS)[number]

function cacheKey(brand: Brand): string {
  return `storefront-seasonal-theme:${brand}`
}

// Same pattern as banner.ts / maintenance.ts: read on every page load,
// rarely changes. 300s shared cache, invalidated right after an admin
// save (server/admin/seasonal-theme.ts), so a change is live at the next
// CDN revalidation. The schedule itself is evaluated in the browser (see
// lib/theme/seasonal.ts), so it starts/ends on time regardless of caching.
const SEASONAL_THEME_CACHE_TTL_SECONDS = 300
// `{ value }` wrapper: a brand with no row caches as { value: null }.
const seasonalThemeCache = createSharedCache<{
  value: SeasonalThemeConfig | null
}>(SEASONAL_THEME_CACHE_TTL_SECONDS, {
  localTtlSeconds: DISPLAY_CONFIG_LOCAL_TTL_SECONDS,
})

function isCacheEntry(
  value: unknown,
): value is { value: SeasonalThemeConfig | null } {
  return typeof value === 'object' && value !== null && 'value' in value
}

export function invalidateSeasonalThemeCache(brand: Brand): Promise<void> {
  return seasonalThemeCache.invalidate([cacheKey(brand)])
}

function toMs(value: string | null): number | null {
  if (!value) return null
  const ms = Date.parse(value)
  return Number.isNaN(ms) ? null : ms
}

/** `brand`'s seasonal theme settings, or null when it has none (Ysrael,
 *  Aspire 365). Public/anon read, nothing sensitive. */
export const resolveSeasonalThemeConfig = createServerOnlyFn(
  async (brand: Brand): Promise<SeasonalThemeConfig | null> => {
    const entry = await seasonalThemeCache.get(
      cacheKey(brand),
      async () => {
        const supabase = getSupabaseServerClient()
        const { data: row, error } = await supabase
          .from('storefront_seasonal_theme')
          .select(
            'mode, schedule_start, schedule_end, announcement_enabled, announcement_text, announcement_after_text, delivery_cutoff, snow_enabled, gift_section_title, gift_collection_id',
          )
          .eq('brand', brand)
          .maybeSingle()
        if (error) throw error
        if (!row) return { value: null }

        let giftCollectionSlug: string | null = null
        if (row.gift_collection_id) {
          const { data: collection, error: collectionError } = await supabase
            .from('collections')
            .select('slug, is_active')
            .eq('id', row.gift_collection_id)
            .maybeSingle()
          if (collectionError) throw collectionError
          if (collection?.is_active) giftCollectionSlug = collection.slug
        }

        return {
          value: {
            mode: row.mode,
            startMs: toMs(row.schedule_start),
            endMs: toMs(row.schedule_end),
            cutoffMs: toMs(row.delivery_cutoff),
            announcementEnabled: row.announcement_enabled,
            announcementText: row.announcement_text,
            announcementAfterText: row.announcement_after_text,
            snowEnabled: row.snow_enabled,
            giftSectionTitle: row.gift_section_title,
            giftCollectionSlug,
          },
        }
      },
      { tags: [cacheKey(brand)], isValid: isCacheEntry },
    )
    return entry.value
  },
)

/** The theme a visit is seeing right now, for analytics (server clock).
 *  Fails open to 'default' — a tracking insert must never fail over it. */
export async function resolveActiveThemeForBrand(
  brand: Brand,
  nowMs = Date.now(),
): Promise<ActiveTheme> {
  try {
    return resolveActiveTheme(await resolveSeasonalThemeConfig(brand), nowMs)
  } catch (err) {
    console.error('resolveActiveThemeForBrand failed:', err)
    return 'default'
  }
}
