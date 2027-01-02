/**
 * Notes a store email Resend didn't accept, so the owner is warned (see
 * server/orders/delivery-problems.ts). One row per subject per day: a failing
 * campaign is one warning, not hundreds. Never throws: the caller's own error
 * is the one that matters.
 */
export async function recordEmailFailure(
  to: string,
  subject: string,
  reason: string,
): Promise<void> {
  // Only customer email: the owner's own notifications aren't a warning.
  if (to === process.env.STORE_OWNER_EMAIL) return
  try {
    const { getSupabaseAdminClient } = await import('#/lib/supabase/admin')
    const day = new Date().toISOString().slice(0, 10)
    const { error } = await getSupabaseAdminClient()
      .from('delivery_problems')
      .upsert(
        {
          key: `store_email:${day}:${subject.slice(0, 200)}`,
          kind: 'store_email',
          message: `Email "${subject.slice(0, 200)}" was not sent (${reason}).`,
        },
        { onConflict: 'key', ignoreDuplicates: true },
      )
    if (error) throw error
  } catch (err) {
    console.error('Could not record an email failure:', err)
  }
}
