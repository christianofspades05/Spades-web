import { createServerFn } from '@tanstack/react-start'
import { requireStaff } from '#/lib/auth/guards'
import { getSupabaseAdminClient } from '#/lib/supabase/admin'

export interface DeliveryProblem {
  key: string
  orderId: string | null
  message: string
  since: string
}

/** What customers didn't receive in the last day and is still open. */
export const listDeliveryProblems = createServerFn({ method: 'GET' }).handler(
  async (): Promise<DeliveryProblem[]> => {
    await requireStaff()
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()
    const { data, error } = await getSupabaseAdminClient()
      .from('delivery_problems')
      .select('key, order_id, message, first_seen_at')
      .is('resolved_at', null)
      .gte('first_seen_at', since)
      .order('first_seen_at', { ascending: false })
      .limit(200)
    if (error) throw error
    return data.map((p) => ({
      key: p.key,
      orderId: p.order_id,
      message: p.message,
      since: p.first_seen_at,
    }))
  },
)
