import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { requireStaff } from '#/lib/auth/guards'
import { getSupabaseAdminClient } from '#/lib/supabase/admin'
import { STOREFRONT_BRANDS } from '#/lib/validation/admin/storefront-sections'
import { setSeasonalThemeSchema } from '#/lib/validation/admin/seasonal-theme'
import { invalidateSeasonalThemeCache } from '#/server/storefront/seasonal-theme'
import { logStaffActivity } from './activity-log'
import type { Database } from '#/types/database.types'
import type { StaffRole } from '#/types/entities'

// Same roles as maintenance mode / banners.
const MANAGE_ROLES: StaffRole[] = ['super_admin', 'admin', 'manager']

export type SeasonalThemeRow =
  Database['public']['Tables']['storefront_seasonal_theme']['Row']

export interface SeasonalThemeAdminData {
  settings: SeasonalThemeRow | null
  collections: { id: string; name: string; slug: string; isActive: boolean }[]
}

export const getSeasonalThemeSettings = createServerFn({ method: 'GET' })
  .validator(z.object({ brand: z.enum(STOREFRONT_BRANDS) }))
  .handler(async ({ data }): Promise<SeasonalThemeAdminData> => {
    await requireStaff()
    const admin = getSupabaseAdminClient()
    const [settingsResult, collectionsResult] = await Promise.all([
      admin
        .from('storefront_seasonal_theme')
        .select('*')
        .eq('brand', data.brand)
        .maybeSingle(),
      admin
        .from('collections')
        .select('id, name, slug, is_active')
        .eq('brand', data.brand)
        .order('name', { ascending: true }),
    ])
    if (settingsResult.error) throw settingsResult.error
    if (collectionsResult.error) throw collectionsResult.error
    return {
      settings: settingsResult.data,
      collections: collectionsResult.data.map((c) => ({
        id: c.id,
        name: c.name,
        slug: c.slug,
        isActive: c.is_active,
      })),
    }
  })

export const setSeasonalTheme = createServerFn({ method: 'POST' })
  .validator(setSeasonalThemeSchema)
  .handler(async ({ data }): Promise<void> => {
    const staff = await requireStaff(MANAGE_ROLES)
    const admin = getSupabaseAdminClient()

    const { error } = await admin.from('storefront_seasonal_theme').upsert(
      {
        brand: data.brand,
        mode: data.mode,
        schedule_start: data.scheduleStart,
        schedule_end: data.scheduleEnd,
        announcement_enabled: data.announcementEnabled,
        announcement_text: data.announcementText,
        announcement_after_text: data.announcementAfterText,
        delivery_cutoff: data.deliveryCutoff,
        snow_enabled: data.snowEnabled,
        gift_section_title: data.giftSectionTitle,
        gift_collection_id: data.giftCollectionId,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'brand' },
    )
    if (error) throw error

    await invalidateSeasonalThemeCache(data.brand)
    await logStaffActivity(
      staff,
      'storefront.seasonal_theme_update',
      'storefront_seasonal_theme',
      null,
      { ...data },
    )
  })
