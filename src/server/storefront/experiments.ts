import { createServerOnlyFn } from '@tanstack/react-start'
import { getSupabaseAdminClient } from '#/lib/supabase/admin'
import {
  createSharedCache,
  DISPLAY_CONFIG_LOCAL_TTL_SECONDS,
} from '#/lib/utils/shared-cache'
import {
  CARD_SIZES_EXPERIMENT_KEY,
  recordedAbVariant,
} from '#/lib/experiments/card-sizes'
import type { AbVariant } from '#/lib/experiments/card-sizes'

// Read on every page load (root loader) and every tracked event, changed
// only by the admin kill switch — which invalidates this right away.
const KILL_SWITCH_CACHE_TTL_SECONDS = 60
const killSwitchCache = createSharedCache<boolean>(
  KILL_SWITCH_CACHE_TTL_SECONDS,
  { localTtlSeconds: DISPLAY_CONFIG_LOCAL_TTL_SECONDS },
)
const killSwitchTag = (key: string) => `storefront-experiment:${key}`

function isBoolean(value: unknown): value is boolean {
  return typeof value === 'boolean'
}

export function invalidateExperimentKillSwitch(key: string): Promise<void> {
  return killSwitchCache.invalidate([killSwitchTag(key)])
}

/** Whether the card-sizes A/B test is switched off (everyone sees A).
 *  Fails open to "not killed" only if the row can't be read at all. */
export const resolveCardSizesKilled = createServerOnlyFn(
  async (): Promise<boolean> =>
    killSwitchCache.get(
      killSwitchTag(CARD_SIZES_EXPERIMENT_KEY),
      async () => {
        const { data, error } = await getSupabaseAdminClient()
          .from('storefront_experiments')
          .select('is_killed')
          .eq('key', CARD_SIZES_EXPERIMENT_KEY)
          .maybeSingle()
        if (error) throw error
        return data?.is_killed ?? false
      },
      { tags: [killSwitchTag(CARD_SIZES_EXPERIMENT_KEY)], isValid: isBoolean },
    ),
)

/** The visitor's A/B group to store on an event or order, from the
 *  request's Cookie header. Null when the test isn't running. Never
 *  throws: tagging must not break tracking or checkout. */
export const resolveRecordedCardSizesVariant = createServerOnlyFn(
  async (
    cookieHeader: string | null | undefined,
  ): Promise<AbVariant | null> => {
    try {
      if (!cookieHeader) return null
      const killed = await resolveCardSizesKilled()
      return recordedAbVariant(cookieHeader, { killed, nowMs: Date.now() })
    } catch {
      return null
    }
  },
)
