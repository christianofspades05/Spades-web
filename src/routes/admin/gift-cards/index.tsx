import { Fragment, useState } from 'react'
import { z } from 'zod'
import {
  createFileRoute,
  Link,
  useNavigate,
  useRouter,
} from '@tanstack/react-router'
import {
  createGiftCards,
  getGiftCardUsage,
  listGiftCards,
  setGiftCardStatus,
} from '#/server/admin/gift-cards'
import type { GiftCardUsageRow } from '#/server/admin/gift-cards'
import { formatGiftCardCode } from '#/lib/gift-cards/gift-card'
import { formatCentsAsPHP, pesosToCents } from '#/lib/utils/money'
import { PageHeader } from '#/components/admin/PageHeader'
import { Badge } from '#/components/admin/Badge'
import { CopyButton } from '#/components/admin/CopyButton'
import {
  buttonDangerClassName,
  buttonPrimaryClassName,
  buttonSecondaryClassName,
  inputClassName,
  labelClassName,
  tableCellClassName,
  tableHeadClassName,
  tableRowClassName,
  tableWrapperClassName,
} from '#/components/admin/ui'

export const Route = createFileRoute('/admin/gift-cards/')({
  validateSearch: z.object({ q: z.string().optional() }),
  loaderDeps: ({ search }) => search,
  loader: async ({ deps }) => ({
    cards: await listGiftCards({ data: { q: deps.q } }),
  }),
  component: GiftCardsPage,
})

const USAGE_LABEL: Record<GiftCardUsageRow['status'], string> = {
  held: 'Waiting for online payment',
  captured: 'Used',
  released: 'Payment not completed — given back',
  restored: 'Order cancelled — given back',
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : 'Something went wrong'
}

function GiftCardsPage() {
  const { cards } = Route.useLoaderData()
  const { q } = Route.useSearch()
  const navigate = useNavigate({ from: Route.fullPath })
  const router = useRouter()

  const [search, setSearch] = useState(q ?? '')
  const [amount, setAmount] = useState('')
  const [quantity, setQuantity] = useState('1')
  const [recipientName, setRecipientName] = useState('')
  const [note, setNote] = useState('')
  const [creating, setCreating] = useState(false)
  const [createError, setCreateError] = useState<string | null>(null)
  const [newCodes, setNewCodes] = useState<string[]>([])

  const [openId, setOpenId] = useState<string | null>(null)
  const [usage, setUsage] = useState<
    Partial<Record<string, GiftCardUsageRow[]>>
  >({})
  const [busyId, setBusyId] = useState<string | null>(null)

  async function handleCreate(event: React.FormEvent) {
    event.preventDefault()
    setCreateError(null)
    const pesos = Number(amount)
    if (!Number.isFinite(pesos) || pesos < 1) {
      setCreateError('Enter an amount of at least ₱1.')
      return
    }
    setCreating(true)
    try {
      const { codes } = await createGiftCards({
        data: {
          amountCents: pesosToCents(pesos),
          quantity: Math.min(
            20,
            Math.max(1, Math.floor(Number(quantity) || 1)),
          ),
          recipientName: recipientName || undefined,
          note: note || undefined,
        },
      })
      setNewCodes(codes)
      setAmount('')
      setQuantity('1')
      setRecipientName('')
      setNote('')
      await router.invalidate()
    } catch (err) {
      setCreateError(errorText(err))
    } finally {
      setCreating(false)
    }
  }

  async function toggleUsage(id: string) {
    if (openId === id) {
      setOpenId(null)
      return
    }
    setOpenId(id)
    if (!usage[id]) {
      const rows = await getGiftCardUsage({ data: { id } })
      setUsage((prev) => ({ ...prev, [id]: rows }))
    }
  }

  async function handleStatus(id: string, status: 'active' | 'disabled') {
    if (
      status === 'disabled' &&
      !window.confirm(
        'Disable this gift card? It can no longer be used at checkout. You can turn it back on later.',
      )
    ) {
      return
    }
    setBusyId(id)
    try {
      await setGiftCardStatus({ data: { id, status } })
      await router.invalidate()
    } catch (err) {
      window.alert(errorText(err))
    } finally {
      setBusyId(null)
    }
  }

  const totalOutstanding = cards
    .filter((c) => c.status === 'active')
    .reduce((sum, c) => sum + c.balanceCents, 0)

  return (
    <div>
      <PageHeader
        title="Gift Cards"
        subtitle={`Customers enter the card number at checkout. Unused value on active cards: ${formatCentsAsPHP(totalOutstanding)}.`}
      />

      <form
        onSubmit={handleCreate}
        className="mb-6 rounded-xl border border-neutral-200 bg-white p-4 shadow-sm"
      >
        <h2 className="mb-3 text-sm font-semibold text-neutral-900">
          Create gift card
        </h2>
        <div className="grid gap-3 sm:grid-cols-4">
          <label className={labelClassName}>
            Amount (₱)
            <input
              type="number"
              min={1}
              step="0.01"
              inputMode="decimal"
              required
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              className={inputClassName}
              placeholder="2000"
            />
          </label>
          <label className={labelClassName}>
            How many
            <input
              type="number"
              min={1}
              max={20}
              value={quantity}
              onChange={(e) => setQuantity(e.target.value)}
              className={inputClassName}
            />
          </label>
          <label className={labelClassName}>
            For (optional)
            <input
              value={recipientName}
              maxLength={120}
              onChange={(e) => setRecipientName(e.target.value)}
              className={inputClassName}
              placeholder="Customer or event"
            />
          </label>
          <label className={labelClassName}>
            Note (optional)
            <input
              value={note}
              maxLength={500}
              onChange={(e) => setNote(e.target.value)}
              className={inputClassName}
              placeholder="e.g. Giveaway winner"
            />
          </label>
        </div>
        <div className="mt-3 flex items-center gap-3">
          <button
            type="submit"
            disabled={creating}
            className={buttonPrimaryClassName}
          >
            {creating ? 'Creating…' : 'Create'}
          </button>
          <p className="text-xs text-neutral-500">
            The card number is made by the system. No change is given if an
            order costs less than the card.
          </p>
        </div>
        {createError && (
          <p className="mt-2 text-sm text-red-600">{createError}</p>
        )}
        {newCodes.length > 0 && (
          <div className="mt-3 rounded-md bg-green-50 p-3 text-sm text-green-900">
            <p className="font-medium">
              {newCodes.length === 1
                ? 'Gift card created:'
                : `${newCodes.length} gift cards created:`}
            </p>
            <ul className="mt-1 space-y-1">
              {newCodes.map((code) => (
                <li key={code} className="flex items-center gap-2 font-mono">
                  {formatGiftCardCode(code)}
                  <CopyButton
                    value={formatGiftCardCode(code)}
                    label="Copy"
                    iconOnly
                  />
                </li>
              ))}
            </ul>
          </div>
        )}
      </form>

      <form
        className="mb-4 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          void navigate({ search: { q: search.trim() || undefined } })
        }}
      >
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search card number, name or note"
          className={`${inputClassName} w-full max-w-sm`}
        />
        <button type="submit" className={buttonSecondaryClassName}>
          Search
        </button>
      </form>

      <div className={tableWrapperClassName}>
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead>
              <tr>
                <th className={tableHeadClassName}>Card number</th>
                <th className={`${tableHeadClassName} text-right`}>Value</th>
                <th className={`${tableHeadClassName} text-right`}>Balance</th>
                <th className={tableHeadClassName}>Status</th>
                <th className={tableHeadClassName}>For / note</th>
                <th className={tableHeadClassName}>Created</th>
                <th className={tableHeadClassName} />
              </tr>
            </thead>
            <tbody>
              {cards.length === 0 && (
                <tr>
                  <td
                    colSpan={7}
                    className={`${tableCellClassName} text-center text-neutral-500`}
                  >
                    {q ? 'No gift cards match.' : 'No gift cards yet.'}
                  </td>
                </tr>
              )}
              {cards.map((card) => {
                const isOpen = openId === card.id
                const rows = usage[card.id]
                return (
                  <Fragment key={card.id}>
                    <tr className={tableRowClassName}>
                      <td className={`${tableCellClassName} whitespace-nowrap`}>
                        <span className="font-mono">
                          {formatGiftCardCode(card.code)}
                        </span>
                        <CopyButton
                          value={formatGiftCardCode(card.code)}
                          label="Copy card number"
                          iconOnly
                        />
                      </td>
                      <td className={`${tableCellClassName} text-right`}>
                        {formatCentsAsPHP(card.initialCents)}
                      </td>
                      <td
                        className={`${tableCellClassName} text-right font-medium`}
                      >
                        {formatCentsAsPHP(card.balanceCents)}
                      </td>
                      <td className={tableCellClassName}>
                        {card.status === 'disabled' ? (
                          <Badge tone="critical">Disabled</Badge>
                        ) : card.balanceCents === 0 ? (
                          <Badge tone="neutral">Used up</Badge>
                        ) : card.balanceCents < card.initialCents ? (
                          <Badge tone="info">Partly used</Badge>
                        ) : (
                          <Badge tone="success">Active</Badge>
                        )}
                      </td>
                      <td className={`${tableCellClassName} text-neutral-600`}>
                        {[card.recipientName, card.note]
                          .filter(Boolean)
                          .join(' · ') || '—'}
                      </td>
                      <td
                        className={`${tableCellClassName} whitespace-nowrap text-neutral-600`}
                      >
                        {new Date(card.createdAt).toLocaleDateString('en-PH', {
                          month: 'short',
                          day: 'numeric',
                          year: 'numeric',
                        })}
                        {card.createdByName && (
                          <span className="block text-xs text-neutral-400">
                            by {card.createdByName}
                          </span>
                        )}
                      </td>
                      <td className={`${tableCellClassName} whitespace-nowrap`}>
                        <div className="flex justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => void toggleUsage(card.id)}
                            className={buttonSecondaryClassName}
                          >
                            {isOpen ? 'Hide' : `History (${card.timesUsed})`}
                          </button>
                          {card.status === 'active' ? (
                            <button
                              type="button"
                              disabled={busyId === card.id}
                              onClick={() =>
                                void handleStatus(card.id, 'disabled')
                              }
                              className={buttonDangerClassName}
                            >
                              Disable
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled={busyId === card.id}
                              onClick={() =>
                                void handleStatus(card.id, 'active')
                              }
                              className={buttonSecondaryClassName}
                            >
                              Enable
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                    {isOpen && (
                      <tr className="border-t border-neutral-100 bg-neutral-50">
                        <td colSpan={7} className="px-4 py-3 text-sm">
                          {!rows ? (
                            <p className="text-neutral-500">Loading…</p>
                          ) : rows.length === 0 ? (
                            <p className="text-neutral-500">
                              Not used on any order yet.
                            </p>
                          ) : (
                            <ul className="space-y-1.5">
                              {rows.map((r) => (
                                <li
                                  key={r.id}
                                  className="flex flex-wrap items-center gap-x-3 gap-y-1"
                                >
                                  <span className="text-neutral-500">
                                    {new Date(r.createdAt).toLocaleString(
                                      'en-PH',
                                      {
                                        month: 'short',
                                        day: 'numeric',
                                        hour: 'numeric',
                                        minute: '2-digit',
                                      },
                                    )}
                                  </span>
                                  {r.orderId && r.orderNumber ? (
                                    <Link
                                      to="/admin/orders/$orderId"
                                      params={{ orderId: r.orderId }}
                                      className="font-medium underline"
                                    >
                                      {r.orderNumber}
                                    </Link>
                                  ) : (
                                    <span className="text-neutral-500">
                                      No order
                                    </span>
                                  )}
                                  <span className="font-medium">
                                    {formatCentsAsPHP(r.amountCents)}
                                  </span>
                                  {r.forfeitedCents > 0 && (
                                    <span className="text-neutral-500">
                                      + {formatCentsAsPHP(r.forfeitedCents)}{' '}
                                      unused (no change)
                                    </span>
                                  )}
                                  <span className="text-neutral-600">
                                    {USAGE_LABEL[r.status]}
                                  </span>
                                  {r.shortfallCents > 0 && (
                                    <Badge tone="warning">
                                      Short {formatCentsAsPHP(r.shortfallCents)}
                                    </Badge>
                                  )}
                                </li>
                              ))}
                            </ul>
                          )}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                )
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}
