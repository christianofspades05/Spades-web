import { Link } from '@tanstack/react-router'
import { ChevronRight } from 'lucide-react'
import { GIFT_CARD_DENOMINATIONS_CENTS } from '#/lib/gift-cards/gift-card'
import { GiftCardArt } from '#/components/storefront/GiftCardArt'

/** Spades-only homepage "GIFT CARDS" block, right after Community Events. */
export function GiftCardsSection({
  standalone = false,
}: {
  /** No events section above it, so it needs its own top spacing. */
  standalone?: boolean
}) {
  return (
    <section
      className={`bg-neutral-950 pb-14 text-white sm:pb-20 ${standalone ? 'pt-14 sm:pt-20' : ''}`}
    >
      <div className="mx-auto max-w-5xl px-4 sm:px-6">
        <h2 className="mb-2 text-center text-sm font-bold tracking-[0.2em] uppercase">
          Gift Cards
        </h2>
        <p className="mb-8 text-center text-sm text-neutral-400">
          Give the gift of Spades. Sent by email right after payment.
        </p>
        <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
          {GIFT_CARD_DENOMINATIONS_CENTS.map((amountCents) => (
            <Link
              key={amountCents}
              to="/gift-cards"
              search={{ amount: amountCents }}
              className="group block"
            >
              <GiftCardArt amountCents={amountCents} />
            </Link>
          ))}
        </div>
        <div className="mt-8 text-center">
          <Link
            to="/gift-cards"
            className="inline-flex items-center gap-1 text-xs font-semibold tracking-[0.2em] text-neutral-300 uppercase hover:text-white"
          >
            Buy a gift card <ChevronRight size={14} />
          </Link>
        </div>
      </div>
    </section>
  )
}
