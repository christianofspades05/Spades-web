import { splitGiftCardPayment } from '#/lib/gift-cards/gift-card'

export interface CheckedGiftCard {
  code: string
  last4: string
  balanceCents: number
}

const inputClass =
  'flex-1 rounded-md border border-neutral-300 bg-white px-3 py-2 font-mono text-sm uppercase tracking-wider text-neutral-900 focus:border-neutral-900 focus:outline-none dark:border-neutral-700 dark:bg-neutral-950 dark:text-white'
const buttonClass =
  'rounded-md border border-neutral-300 px-4 py-2 text-sm font-medium text-neutral-900 hover:bg-neutral-50 disabled:opacity-50 dark:border-neutral-700 dark:text-white dark:hover:bg-neutral-900'

/**
 * The panel under "Pay with gift card" at checkout: enter the card number,
 * see what it covers, and pick how to pay any remainder. The amounts shown
 * are a preview; the server recomputes and applies them when the order is
 * placed (place-order.ts).
 */
export function GiftCardPayment({
  input,
  onInputChange,
  card,
  checking,
  error,
  onCheck,
  onRemove,
  totalCents,
  remainderMethod,
  onRemainderMethodChange,
  codDisabledReason,
  onlineLabel,
  formatPrice,
}: {
  input: string
  onInputChange: (value: string) => void
  card: CheckedGiftCard | null
  checking: boolean
  error: string | null
  onCheck: () => void
  onRemove: () => void
  totalCents: number
  remainderMethod: 'cod' | 'online'
  onRemainderMethodChange: (next: 'cod' | 'online') => void
  codDisabledReason: string | null
  onlineLabel: string
  formatPrice: (cents: number) => string
}) {
  const split = card
    ? splitGiftCardPayment(totalCents, card.balanceCents)
    : null

  return (
    <div className="space-y-3 rounded-md border border-neutral-200 px-4 py-3 dark:border-neutral-800">
      {!card ? (
        // A plain div, not a nested <form> (the checkout page is one form).
        <div className="flex gap-2">
          <input
            value={input}
            onChange={(e) => onInputChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return
              e.preventDefault()
              onCheck()
            }}
            placeholder="Gift card number"
            autoComplete="off"
            spellCheck={false}
            className={inputClass}
          />
          <button
            type="button"
            onClick={onCheck}
            disabled={checking || !input.trim()}
            className={buttonClass}
          >
            {checking ? 'Checking…' : 'Apply'}
          </button>
        </div>
      ) : (
        <div className="flex items-start justify-between gap-3 rounded-md bg-green-50 px-3 py-2 dark:bg-green-950/30">
          <div className="text-sm text-green-800 dark:text-green-300">
            <p className="font-medium">
              Gift card •••• {card.last4} — {formatPrice(card.balanceCents)}
            </p>
            {split && split.coversTotal && (
              <p className="text-xs text-green-700 dark:text-green-400">
                Covers your whole order.
                {split.forfeitedCents > 0 &&
                  ` No change is given — the ${formatPrice(split.forfeitedCents)} left on the card will not be kept.`}
              </p>
            )}
            {split && !split.coversTotal && (
              <p className="text-xs text-green-700 dark:text-green-400">
                Pays {formatPrice(split.appliedCents)} of your order.
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onRemove}
            className="text-sm text-green-700 underline hover:text-green-900 dark:text-green-400"
          >
            Remove
          </button>
        </div>
      )}

      {error && (
        <p className="text-sm text-red-700 dark:text-red-400">{error}</p>
      )}

      {split && !split.coversTotal && (
        <div>
          <p className="mb-2 text-sm font-medium text-neutral-900 dark:text-white">
            Pay the remaining {formatPrice(split.remainderCents)} by:
          </p>
          <div className="space-y-2">
            <label
              className={`flex items-center gap-3 rounded-md border px-3 py-2 text-sm ${
                codDisabledReason
                  ? 'cursor-not-allowed border-neutral-200 opacity-50 dark:border-neutral-800'
                  : remainderMethod === 'cod'
                    ? 'cursor-pointer border-neutral-900 dark:border-white'
                    : 'cursor-pointer border-neutral-200 dark:border-neutral-800'
              }`}
            >
              <input
                type="radio"
                name="gift-card-remainder"
                disabled={!!codDisabledReason}
                checked={remainderMethod === 'cod'}
                onChange={() => onRemainderMethodChange('cod')}
              />
              <span className="flex-1 text-neutral-900 dark:text-white">
                Cash on Delivery
                {codDisabledReason && (
                  <span className="block text-xs text-neutral-500 dark:text-neutral-400">
                    {codDisabledReason}
                  </span>
                )}
              </span>
            </label>
            <label
              className={`flex cursor-pointer items-center gap-3 rounded-md border px-3 py-2 text-sm ${
                remainderMethod === 'online'
                  ? 'border-neutral-900 dark:border-white'
                  : 'border-neutral-200 dark:border-neutral-800'
              }`}
            >
              <input
                type="radio"
                name="gift-card-remainder"
                checked={remainderMethod === 'online'}
                onChange={() => onRemainderMethodChange('online')}
              />
              <span className="flex-1 text-neutral-900 dark:text-white">
                {onlineLabel}
              </span>
            </label>
          </div>
        </div>
      )}
    </div>
  )
}
