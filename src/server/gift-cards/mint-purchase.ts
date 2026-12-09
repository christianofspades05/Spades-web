/**
 * Server-only: turns a paid gift card purchase into a real card and emails
 * it. Shared by the Xendit webhook and the cron's live re-check. Import
 * dynamically from inside handlers.
 */
import type { getSupabaseAdminClient } from '#/lib/supabase/admin'
import type { PaymentProvider } from '#/types/database.types'
import { generateGiftCardCode } from '#/lib/gift-cards/gift-card'

type Admin = ReturnType<typeof getSupabaseAdminClient>

export async function mintGiftCardPurchase(
  admin: Admin,
  purchaseId: string,
  provider: PaymentProvider,
  providerReference: string,
): Promise<void> {
  let minted: { giftCardId: string; code: string; created: boolean } | null =
    null
  // A new random code clashing with an existing one is practically
  // impossible, but the unique constraint is the real guarantee.
  for (let attempt = 0; attempt < 5 && !minted; attempt++) {
    const { data, error } = await admin.rpc('mint_gift_card_purchase', {
      p_purchase_id: purchaseId,
      p_code: generateGiftCardCode(),
      p_provider: provider,
      p_reference: providerReference,
    })
    if (!error) minted = data
    else if (error.code !== '23505' || attempt === 4) throw error
  }
  if (!minted) return

  const { data: purchase, error } = await admin
    .from('gift_card_purchases')
    .select('*')
    .eq('id', purchaseId)
    .single()
  if (error) throw error
  // Emailed once — a retried webhook doesn't resend.
  if (purchase.email_sent_at) return

  try {
    const { sendEmail, withDisplayName } = await import('#/lib/email/resend')
    const { giftCardEmailHtml, giftCardEmailSubject } =
      await import('#/lib/email/templates/gift-card')
    const from = withDisplayName(
      'Spades Official',
      process.env.RESEND_FROM_EMAIL_ORDERS,
    )
    const shopUrl = process.env.SITE_URL ?? 'https://www.spades-official.com'
    const base = {
      code: minted.code,
      amountCents: purchase.amount_cents,
      message: purchase.message,
      shopUrl,
    }
    if (purchase.recipient_email) {
      const forRecipient = {
        ...base,
        toName: purchase.recipient_name ?? 'there',
        fromName: purchase.buyer_name,
      }
      await sendEmail({
        to: purchase.recipient_email,
        subject: giftCardEmailSubject(forRecipient),
        from,
        html: giftCardEmailHtml(forRecipient),
      })
    }
    const forBuyer = {
      ...base,
      toName: purchase.buyer_name,
      isBuyerCopy: Boolean(purchase.recipient_email),
      recipientName: purchase.recipient_name,
      message: purchase.recipient_email ? purchase.message : null,
    }
    await sendEmail({
      to: purchase.buyer_email,
      subject: giftCardEmailSubject(forBuyer),
      from,
      html: giftCardEmailHtml(forBuyer),
    })
    await admin
      .from('gift_card_purchases')
      .update({ email_sent_at: new Date().toISOString() })
      .eq('id', purchaseId)
  } catch (err) {
    // The card exists either way; staff can resend from Gift Cards.
    console.error('Failed to send gift card email:', err)
  }
}

/** Abandoned or failed payment — nothing was reserved, just mark it. */
export async function expireGiftCardPurchase(
  admin: Admin,
  purchaseId: string,
): Promise<void> {
  await admin
    .from('gift_card_purchases')
    .update({ status: 'expired', expired_at: new Date().toISOString() })
    .eq('id', purchaseId)
    .eq('status', 'pending')
}

function providerFromChannel(channel: string | null): PaymentProvider {
  const c = (channel ?? '').toUpperCase()
  if (c.includes('GCASH')) return 'gcash'
  if (c.includes('MAYA')) return 'paymaya'
  if (c.includes('CARD')) return 'card'
  return 'other'
}

/**
 * Asks Xendit whether a gift card purchase was paid and, if so, creates and
 * emails the card (idempotent). Checks the payment session first, then the
 * transactions list: a QR/e-wallet payment can complete seconds after the
 * session expired, leaving the session EXPIRED with the money taken anyway.
 * Returns 'paid' or 'unpaid'; throws if Xendit couldn't be asked.
 */
export async function settleGiftCardPurchaseFromXendit(
  admin: Admin,
  purchaseId: string,
  sessionId: string | null,
): Promise<'paid' | 'unpaid'> {
  const {
    getXenditPaymentStatus,
    getXenditPaymentChannel,
    findXenditPaymentByReference,
  } = await import('#/lib/xendit/client')
  if (sessionId) {
    const live = await getXenditPaymentStatus(sessionId)
    if (live.paid) {
      const channel = live.paymentId
        ? await getXenditPaymentChannel(live.paymentId)
        : null
      await mintGiftCardPurchase(
        admin,
        purchaseId,
        providerFromChannel(channel),
        live.id,
      )
      return 'paid'
    }
  }
  const late = await findXenditPaymentByReference(purchaseId)
  if (!late) return 'unpaid'
  await mintGiftCardPurchase(
    admin,
    purchaseId,
    providerFromChannel(late.channel),
    late.paymentId,
  )
  return 'paid'
}
