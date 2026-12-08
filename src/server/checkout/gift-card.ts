/**
 * Checkout's "Check gift card" button: tells the customer what their card
 * is worth so the page can show how much it covers. Read-only; the card is
 * only actually used when the order is placed (place-order.ts).
 */
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { getSupabaseAdminClient } from '#/lib/supabase/admin'

export const checkGiftCard = createServerFn({ method: 'POST' })
  .validator(z.object({ code: z.string().trim().min(1).max(40) }))
  .handler(
    async ({
      data,
    }): Promise<{ code: string; last4: string; balanceCents: number }> => {
      const { findUsableGiftCard } =
        await import('#/server/gift-cards/internal')
      const card = await findUsableGiftCard(getSupabaseAdminClient(), data.code)
      return {
        code: card.code,
        last4: card.code.slice(-4),
        balanceCents: card.balanceCents,
      }
    },
  )
