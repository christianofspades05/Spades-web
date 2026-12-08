import { useEffect, useState } from 'react'
import { z } from 'zod'
import { createFileRoute, Link, notFound } from '@tanstack/react-router'
import { GIFT_CARD_DENOMINATIONS_CENTS } from '#/lib/gift-cards/gift-card'
import { giftCardPurchaseSchema } from '#/lib/validation/gift-card-purchase'
import {
  getGiftCardPurchaseStatus,
  startGiftCardPurchase,
} from '#/server/gift-cards/purchase'
import { GiftCardArt } from '#/components/storefront/GiftCardArt'
import {
  buttonPrimaryClassName,
  inputClassName,
  labelClassName,
} from '#/components/storefront/ui'
import { formatCentsAsPHP } from '#/lib/utils/money'
import { getErrorMessage } from '#/lib/utils/errors'

export const Route = createFileRoute('/gift-cards/')({
  validateSearch: z.object({
    amount: z.number().int().optional().catch(undefined),
    purchase: z.string().uuid().optional().catch(undefined),
    paymentFailed: z.boolean().optional().catch(undefined),
  }),
  loader: ({ context }) => {
    // Sold on the Spades store only.
    if (context.storefrontScope.brand !== 'spades') throw notFound()
  },
  head: () => ({ meta: [{ title: 'Gift Cards — Spades' }] }),
  component: GiftCardsPage,
})

function GiftCardsPage() {
  const { purchase } = Route.useSearch()
  return (
    <div className="mx-auto max-w-3xl px-6 py-12 sm:py-16">
      {purchase ? <ThankYou purchaseId={purchase} /> : <BuyForm />}
    </div>
  )
}

function BuyForm() {
  const { amount, paymentFailed } = Route.useSearch()
  const initialAmount = (
    GIFT_CARD_DENOMINATIONS_CENTS as readonly number[]
  ).includes(amount ?? -1)
    ? (amount as number)
    : GIFT_CARD_DENOMINATIONS_CENTS[1]
  const [amountCents, setAmountCents] = useState<number>(initialAmount)
  const [buyerName, setBuyerName] = useState('')
  const [buyerEmail, setBuyerEmail] = useState('')
  const [forSomeoneElse, setForSomeoneElse] = useState(false)
  const [recipientName, setRecipientName] = useState('')
  const [recipientEmail, setRecipientEmail] = useState('')
  const [message, setMessage] = useState('')
  const [error, setError] = useState<string | null>(
    paymentFailed
      ? "Your payment didn't go through. No card was made — you can try again."
      : null,
  )
  const [paying, setPaying] = useState(false)

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault()
    setError(null)
    const input = {
      amountCents,
      buyerName,
      buyerEmail,
      forSomeoneElse,
      recipientName: forSomeoneElse ? recipientName : undefined,
      recipientEmail: forSomeoneElse ? recipientEmail : undefined,
      message: forSomeoneElse ? message : undefined,
    }
    const parsed = giftCardPurchaseSchema.safeParse(input)
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? 'Please check your details.')
      return
    }
    setPaying(true)
    try {
      const { paymentUrl } = await startGiftCardPurchase({ data: input })
      window.location.href = paymentUrl
    } catch (err) {
      setError(getErrorMessage(err))
      setPaying(false)
    }
  }

  return (
    <>
      <h1 className="text-3xl font-semibold text-neutral-900 dark:text-neutral-50">
        Gift Cards
      </h1>
      <p className="mt-2 text-neutral-600 dark:text-neutral-400">
        Give the gift of Spades. The card number is sent by email right after
        payment, and can be used at checkout on spades-official.com.
      </p>

      <form onSubmit={handleSubmit} className="mt-8 space-y-8">
        <fieldset>
          <legend className="mb-3 text-sm font-semibold text-neutral-900 dark:text-white">
            Choose an amount
          </legend>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {GIFT_CARD_DENOMINATIONS_CENTS.map((cents) => (
              <button
                key={cents}
                type="button"
                aria-pressed={amountCents === cents}
                onClick={() => setAmountCents(cents)}
                className="group block text-left"
              >
                <GiftCardArt
                  amountCents={cents}
                  selected={amountCents === cents}
                />
              </button>
            ))}
          </div>
        </fieldset>

        <fieldset className="grid gap-4 sm:grid-cols-2">
          <legend className="mb-3 text-sm font-semibold text-neutral-900 dark:text-white">
            Your details
          </legend>
          <label className={labelClassName}>
            Your name
            <input
              value={buyerName}
              onChange={(e) => setBuyerName(e.target.value)}
              autoComplete="name"
              maxLength={120}
              className={inputClassName}
            />
          </label>
          <label className={labelClassName}>
            Your email
            <input
              type="email"
              value={buyerEmail}
              onChange={(e) => setBuyerEmail(e.target.value)}
              autoComplete="email"
              className={inputClassName}
            />
          </label>
        </fieldset>

        <div>
          <label className="flex items-center gap-2 text-sm font-medium text-neutral-900 dark:text-white">
            <input
              type="checkbox"
              checked={forSomeoneElse}
              onChange={(e) => setForSomeoneElse(e.target.checked)}
            />
            Send it to someone else as a gift
          </label>
          {forSomeoneElse && (
            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              <label className={labelClassName}>
                Their name
                <input
                  value={recipientName}
                  onChange={(e) => setRecipientName(e.target.value)}
                  maxLength={120}
                  className={inputClassName}
                />
              </label>
              <label className={labelClassName}>
                Their email
                <input
                  type="email"
                  value={recipientEmail}
                  onChange={(e) => setRecipientEmail(e.target.value)}
                  className={inputClassName}
                />
              </label>
              <label className={`${labelClassName} sm:col-span-2`}>
                Message (optional)
                <textarea
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  maxLength={300}
                  rows={3}
                  className={inputClassName}
                  placeholder="Merry Christmas!"
                />
              </label>
            </div>
          )}
        </div>

        <ul className="space-y-1 text-xs text-neutral-500 dark:text-neutral-400">
          <li>• Paid online (GCash, Maya, cards, bank transfer).</li>
          <li>
            • At checkout, choose “Pay with gift card”. If the order costs more,
            pay the rest by Cash on Delivery or online.
          </li>
          <li>• No change is given if the order costs less than the card.</li>
          <li>• For deliveries in the Philippines.</li>
        </ul>

        {error && (
          <p className="rounded-md bg-red-50 px-4 py-2 text-sm text-red-700 dark:bg-red-950/40 dark:text-red-300">
            {error}
          </p>
        )}

        <button
          type="submit"
          disabled={paying}
          className={`${buttonPrimaryClassName} w-full sm:w-auto`}
        >
          {paying
            ? 'Redirecting to payment…'
            : `Pay ${formatCentsAsPHP(amountCents)}`}
        </button>
      </form>
    </>
  )
}

function ThankYou({ purchaseId }: { purchaseId: string }) {
  const [state, setState] = useState<Awaited<
    ReturnType<typeof getGiftCardPurchaseStatus>
  > | null>(null)
  const [tries, setTries] = useState(0)

  // Xendit's confirmation can land a few seconds after the customer is
  // sent back here — check again for up to about a minute.
  useEffect(() => {
    let cancelled = false
    void getGiftCardPurchaseStatus({ data: { id: purchaseId } }).then((s) => {
      if (cancelled) return
      setState(s)
      if (s?.status === 'pending' && tries < 30) {
        setTimeout(() => setTries((t) => t + 1), 2000)
      }
    })
    return () => {
      cancelled = true
    }
  }, [purchaseId, tries])

  if (!state) {
    return <p className="text-neutral-500">Checking your payment…</p>
  }
  if (state.status === 'paid') {
    return (
      <div className="text-center">
        <div className="mx-auto max-w-xs">
          <GiftCardArt amountCents={state.amountCents} />
        </div>
        <h1 className="mt-8 text-2xl font-semibold text-neutral-900 dark:text-white">
          Thank you! Your gift card is on its way.
        </h1>
        <p className="mt-2 text-neutral-600 dark:text-neutral-400">
          We emailed the card number to {state.emailedTo.join(' and ')}. Check
          the spam folder if you don't see it in a few minutes.
        </p>
        <Link to="/" className={`${buttonPrimaryClassName} mx-auto mt-8`}>
          Back to shop
        </Link>
      </div>
    )
  }
  if (state.status === 'expired') {
    return (
      <div className="text-center">
        <h1 className="text-2xl font-semibold text-neutral-900 dark:text-white">
          Payment not completed
        </h1>
        <p className="mt-2 text-neutral-600 dark:text-neutral-400">
          No card was made and you weren't charged.
        </p>
        <Link
          to="/gift-cards"
          className={`${buttonPrimaryClassName} mx-auto mt-8`}
        >
          Try again
        </Link>
      </div>
    )
  }
  return (
    <div className="text-center">
      <h1 className="text-2xl font-semibold text-neutral-900 dark:text-white">
        Confirming your payment…
      </h1>
      <p className="mt-2 text-neutral-600 dark:text-neutral-400">
        {tries >= 30
          ? 'This is taking longer than usual. Once your payment is confirmed, the card will be emailed to you — no need to pay again.'
          : 'This usually takes a few seconds.'}
      </p>
    </div>
  )
}
