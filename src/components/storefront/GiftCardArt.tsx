import { formatCentsAsPHP } from '#/lib/utils/money'

/** The gift card itself, drawn as a card (homepage tiles and the buy page). */
export function GiftCardArt({
  amountCents,
  selected = false,
}: {
  amountCents: number
  selected?: boolean
}) {
  return (
    <div
      data-gift-card-art=""
      className={`sf-giftcard relative flex aspect-[1.6] w-full flex-col justify-between overflow-hidden rounded-xl border bg-gradient-to-br from-neutral-800 via-neutral-900 to-black p-4 text-white shadow-lg transition sm:p-5 ${
        selected
          ? 'border-white ring-2 ring-white'
          : 'border-neutral-700 group-hover:border-neutral-400'
      }`}
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -top-10 -right-10 h-32 w-32 rounded-full bg-white/5"
      />
      <div className="flex items-start justify-between">
        <span className="text-sm font-black tracking-[0.25em] sm:text-base">
          SPADES
        </span>
        <span className="text-lg leading-none" aria-hidden="true">
          ♠
        </span>
      </div>
      <div>
        <p className="sf-giftcard-label text-[10px] font-semibold tracking-[0.2em] text-neutral-400 uppercase">
          Gift card
        </p>
        <p className="text-xl font-bold tabular-nums sm:text-2xl">
          {formatCentsAsPHP(amountCents).replace(/\.00$/, '')}
        </p>
      </div>
    </div>
  )
}
