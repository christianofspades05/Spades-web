/**
 * Storefront "Buy a gift card": starts an online (Xendit) payment for a
 * gift card, and reports a purchase's status for the thank-you screen.
 * The card itself is only created once payment is confirmed
 * (mint-purchase.ts, from the Xendit webhook).
 */
import { createServerFn } from '@tanstack/react-start'
import { getRequestUrl } from '@tanstack/react-start/server'
import { z } from 'zod'
import { getSupabaseAdminClient } from '#/lib/supabase/admin'
import { giftCardPurchaseSchema } from '#/lib/validation/gift-card-purchase'
import { getStorefrontScope } from '#/server/storefront/domain'

export const startGiftCardPurchase = createServerFn({ method: 'POST' })
  .validator(giftCardPurchaseSchema)
  .handler(async ({ data }): Promise<{ paymentUrl: string }> => {
    const scope = await getStorefrontScope()
    if (scope.brand !== 'spades') {
      throw new Error('Gift cards are only sold on the Spades store.')
    }
    const admin = getSupabaseAdminClient()
    const { data: purchase, error } = await admin
      .from('gift_card_purchases')
      .insert({
        amount_cents: data.amountCents,
        buyer_name: data.buyerName,
        buyer_email: data.buyerEmail,
        recipient_name: data.forSomeoneElse ? data.recipientName : null,
        recipient_email: data.forSomeoneElse ? data.recipientEmail : null,
        message: data.message || null,
      })
      .select('id')
      .single()
    if (error) throw error

    const { createXenditHostedPayment } = await import('#/lib/xendit/client')
    const origin = getRequestUrl().origin
    const payment = await createXenditHostedPayment({
      referenceId: purchase.id,
      amount: data.amountCents / 100,
      payerEmail: data.buyerEmail,
      description: `Spades gift card ₱${(data.amountCents / 100).toLocaleString('en-PH')}`,
      successUrl: `${origin}/gift-cards?purchase=${purchase.id}`,
      failureUrl: `${origin}/gift-cards?paymentFailed=true`,
      lifetimeSeconds: 600,
    })
    await admin
      .from('gift_card_purchases')
      .update({ xendit_payment_id: payment.id })
      .eq('id', purchase.id)
    return { paymentUrl: payment.url }
  })

export const getGiftCardPurchaseStatus = createServerFn({ method: 'GET' })
  .validator(z.object({ id: z.string().uuid() }))
  .handler(
    async ({
      data,
    }): Promise<{
      status: 'pending' | 'paid' | 'expired'
      amountCents: number
      emailedTo: string[]
    } | null> => {
      const admin = getSupabaseAdminClient()
      const { data: purchase, error } = await admin
        .from('gift_card_purchases')
        .select('status, amount_cents, buyer_email, recipient_email')
        .eq('id', data.id)
        .maybeSingle()
      if (error) throw error
      if (!purchase) return null
      // Never the card number here — it's only sent by email.
      return {
        status: purchase.status,
        amountCents: purchase.amount_cents,
        emailedTo: [purchase.recipient_email, purchase.buyer_email].filter(
          (e): e is string => !!e,
        ),
      }
    },
  )
