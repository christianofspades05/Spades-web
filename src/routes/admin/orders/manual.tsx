import { useState } from 'react'
import { X } from 'lucide-react'
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router'
import {
  createManualOrder,
  listManualOrders,
} from '#/server/admin/manual-orders'
import {
  getVariantsForOrderEdit,
  searchProductsForPicker,
} from '#/server/admin/products'
import type {
  OrderEditVariantOption,
  ProductPickerResult,
} from '#/server/admin/products'
import {
  STOREFRONT_BRAND_LABELS,
  STOREFRONT_BRANDS,
} from '#/lib/validation/admin/storefront-sections'
import { centsToPesos, formatCentsAsPHP, pesosToCents } from '#/lib/utils/money'
import { getErrorMessage } from '#/lib/utils/errors'
import { PageHeader } from '#/components/admin/PageHeader'
import { Card } from '#/components/admin/Card'
import { StatusBadge } from '#/components/admin/Badge'
import {
  buttonPrimaryClassName,
  buttonSecondaryClassName,
  inputClassName,
  tableCellClassName,
  tableHeadClassName,
  tableRowClassName,
  tableWrapperClassName,
} from '#/components/admin/ui'

export const Route = createFileRoute('/admin/orders/manual')({
  loader: () => listManualOrders(),
  component: ManualOrdersPage,
})

function ManualOrdersPage() {
  const orders = Route.useLoaderData()
  const [creating, setCreating] = useState(false)

  return (
    <div className="w-full px-4 py-6 sm:px-8 sm:py-10">
      <PageHeader
        title="Manual Orders"
        subtitle="Orders you record by hand for friends or special customers, with your own total."
        action={
          !creating && (
            <button
              type="button"
              onClick={() => setCreating(true)}
              className={buttonPrimaryClassName}
            >
              New manual order
            </button>
          )
        }
      />

      {creating && <ManualOrderForm onCancel={() => setCreating(false)} />}

      {orders.length === 0 ? (
        <p className="text-sm text-neutral-500">No manual orders yet.</p>
      ) : (
        <div className={tableWrapperClassName}>
          <table className="w-full text-sm">
            <thead>
              <tr>
                <th className={tableHeadClassName}>Order</th>
                <th className={tableHeadClassName}>Date</th>
                <th className={tableHeadClassName}>Customer</th>
                <th className={tableHeadClassName}>Items</th>
                <th className={`${tableHeadClassName} text-right`}>
                  Regular price
                </th>
                <th className={`${tableHeadClassName} text-right`}>Total</th>
                <th className={tableHeadClassName}>Status</th>
              </tr>
            </thead>
            <tbody>
              {orders.map((o) => (
                <tr
                  key={o.id}
                  className={
                    o.status === 'cancelled'
                      ? `${tableRowClassName} opacity-60 line-through decoration-2`
                      : tableRowClassName
                  }
                >
                  <td className={tableCellClassName}>
                    <Link
                      to="/admin/orders/$orderId"
                      params={{ orderId: o.id }}
                      className="font-medium text-neutral-900 hover:underline"
                    >
                      {o.orderNumber}
                    </Link>
                  </td>
                  <td className={`${tableCellClassName} text-neutral-600`}>
                    {new Date(o.placedAt).toLocaleDateString('en-US', {
                      month: 'short',
                      day: 'numeric',
                      year: 'numeric',
                    })}
                  </td>
                  <td className={tableCellClassName}>
                    {o.customerName ?? '—'}
                  </td>
                  <td className={tableCellClassName}>{o.itemCount}</td>
                  <td
                    className={`${tableCellClassName} text-right text-neutral-500`}
                  >
                    {formatCentsAsPHP(o.subtotalCents)}
                  </td>
                  <td
                    className={`${tableCellClassName} text-right font-medium`}
                  >
                    {formatCentsAsPHP(o.totalCents)}
                  </td>
                  <td className={tableCellClassName}>
                    <StatusBadge kind="order" status={o.status} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

interface Line {
  variantId: string
  productName: string
  variantLabel: string
  priceCents: number
  quantity: number
}

function ManualOrderForm({ onCancel }: { onCancel: () => void }) {
  const navigate = useNavigate()
  const [customerName, setCustomerName] = useState('')
  const [phone, setPhone] = useState('')
  const [email, setEmail] = useState('')
  const [address, setAddress] = useState('')
  const [brand, setBrand] =
    useState<(typeof STOREFRONT_BRANDS)[number]>('spades')
  const [lines, setLines] = useState<Line[]>([])
  // Null = follow the regular price; a number = staff's custom total.
  const [customTotal, setCustomTotal] = useState<string | null>(null)
  const [paid, setPaid] = useState(true)
  const [paymentMethod, setPaymentMethod] = useState<
    'cash' | 'gcash' | 'bank_transfer' | 'other'
  >('cash')
  const [notes, setNotes] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Product picker: search -> product -> size + qty -> add.
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<ProductPickerResult[]>([])
  const [searching, setSearching] = useState(false)
  const [picked, setPicked] = useState<ProductPickerResult | null>(null)
  const [options, setOptions] = useState<OrderEditVariantOption[]>([])
  const [variantId, setVariantId] = useState('')
  const [quantity, setQuantity] = useState(1)

  const subtotalCents = lines.reduce(
    (sum, l) => sum + l.priceCents * l.quantity,
    0,
  )
  const totalCents =
    customTotal === null || customTotal === ''
      ? subtotalCents
      : pesosToCents(Number(customTotal))
  const difference = totalCents - subtotalCents

  async function search(event: React.FormEvent) {
    event.preventDefault()
    setSearching(true)
    try {
      setResults(
        await searchProductsForPicker({ data: { q: query || undefined } }),
      )
    } catch (err) {
      setError(getErrorMessage(err))
    } finally {
      setSearching(false)
    }
  }

  async function pick(product: ProductPickerResult) {
    setPicked(product)
    setResults([])
    setVariantId('')
    setQuantity(1)
    try {
      setOptions(
        await getVariantsForOrderEdit({ data: { productId: product.id } }),
      )
    } catch (err) {
      setError(getErrorMessage(err))
    }
  }

  function addLine() {
    const option = options.find((o) => o.id === variantId)
    if (!picked || !option) return
    setLines((prev) => {
      const existing = prev.findIndex((l) => l.variantId === option.id)
      if (existing >= 0) {
        return prev.map((l, i) =>
          i === existing ? { ...l, quantity: l.quantity + quantity } : l,
        )
      }
      return [
        ...prev,
        {
          variantId: option.id,
          productName: picked.name,
          variantLabel: option.label,
          priceCents: option.priceCents,
          quantity,
        },
      ]
    })
    setPicked(null)
    setOptions([])
    setVariantId('')
    setQuantity(1)
  }

  async function submit() {
    setError(null)
    if (!customerName.trim()) {
      setError('Enter the customer name.')
      return
    }
    if (lines.length === 0) {
      setError('Add at least one product.')
      return
    }
    if (!Number.isFinite(totalCents) || totalCents < 0) {
      setError('Enter a valid total.')
      return
    }
    setSubmitting(true)
    try {
      const order = await createManualOrder({
        data: {
          customerName: customerName.trim(),
          phone: phone.trim() || undefined,
          email: email.trim() || undefined,
          address: address.trim() || undefined,
          brand,
          items: lines.map((l) => ({
            variantId: l.variantId,
            quantity: l.quantity,
          })),
          totalCents,
          paid,
          paymentMethod,
          notes: notes.trim() || undefined,
        },
      })
      await navigate({
        to: '/admin/orders/$orderId',
        params: { orderId: order.id },
      })
    } catch (err) {
      setError(getErrorMessage(err))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Card className="mb-6 flex flex-col gap-5 p-5">
      <h2 className="text-sm font-semibold uppercase tracking-wide text-neutral-500">
        New manual order
      </h2>

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium text-neutral-700">Customer name *</span>
          <input
            value={customerName}
            onChange={(e) => setCustomerName(e.target.value)}
            maxLength={200}
            className={inputClassName}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium text-neutral-700">Phone</span>
          <input
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            maxLength={50}
            className={inputClassName}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium text-neutral-700">Email (optional)</span>
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            maxLength={320}
            className={inputClassName}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium text-neutral-700">Brand</span>
          <select
            value={brand}
            onChange={(e) =>
              setBrand(e.target.value as (typeof STOREFRONT_BRANDS)[number])
            }
            className={inputClassName}
          >
            {STOREFRONT_BRANDS.map((b) => (
              <option key={b} value={b}>
                {STOREFRONT_BRAND_LABELS[b]}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm sm:col-span-2">
          <span className="font-medium text-neutral-700">
            Address / pickup (optional)
          </span>
          <input
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            maxLength={500}
            placeholder="e.g. Pickup at the shop"
            className={inputClassName}
          />
        </label>
      </div>

      <div className="flex flex-col gap-3">
        <p className="text-sm font-medium text-neutral-700">Products</p>
        {lines.length > 0 && (
          <ul className="flex flex-col divide-y divide-neutral-100 rounded-md border border-neutral-200">
            {lines.map((line, index) => (
              <li
                key={line.variantId}
                className="flex items-center gap-3 px-3 py-2 text-sm"
              >
                <div className="min-w-0 flex-1">
                  <div className="font-medium text-neutral-900">
                    {line.productName}
                  </div>
                  <div className="text-xs text-neutral-500">
                    {line.variantLabel} · {formatCentsAsPHP(line.priceCents)}{' '}
                    each
                  </div>
                </div>
                <input
                  type="number"
                  min="1"
                  aria-label={`Quantity of ${line.productName}`}
                  value={line.quantity}
                  onChange={(e) => {
                    const q = Math.max(1, Number(e.target.value) || 1)
                    setLines((prev) =>
                      prev.map((l, i) =>
                        i === index ? { ...l, quantity: q } : l,
                      ),
                    )
                  }}
                  className={`${inputClassName} w-16`}
                />
                <span className="w-24 text-right">
                  {formatCentsAsPHP(line.priceCents * line.quantity)}
                </span>
                <button
                  type="button"
                  aria-label={`Remove ${line.productName}`}
                  onClick={() =>
                    setLines((prev) => prev.filter((_, i) => i !== index))
                  }
                  className="text-neutral-400 hover:text-neutral-700"
                >
                  <X size={16} />
                </button>
              </li>
            ))}
          </ul>
        )}

        {picked ? (
          <div className="flex flex-wrap items-center gap-2 rounded-md bg-neutral-50 p-3 text-sm">
            <span className="font-medium">{picked.name}</span>
            <select
              value={variantId}
              onChange={(e) => setVariantId(e.target.value)}
              className={`${inputClassName} w-auto`}
            >
              <option value="">Pick size…</option>
              {options
                .filter((o) => o.isActive)
                .map((o) => (
                  <option
                    key={o.id}
                    value={o.id}
                    disabled={o.quantityAvailable <= 0}
                  >
                    {o.label} · {formatCentsAsPHP(o.priceCents)} ·{' '}
                    {o.quantityAvailable} in stock
                  </option>
                ))}
            </select>
            <input
              type="number"
              min="1"
              aria-label="Quantity"
              value={quantity}
              onChange={(e) =>
                setQuantity(Math.max(1, Number(e.target.value) || 1))
              }
              className={`${inputClassName} w-16`}
            />
            <button
              type="button"
              disabled={!variantId}
              onClick={addLine}
              className={buttonPrimaryClassName}
            >
              Add
            </button>
            <button
              type="button"
              onClick={() => setPicked(null)}
              className={buttonSecondaryClassName}
            >
              Back
            </button>
          </div>
        ) : (
          <form onSubmit={search} className="flex flex-col gap-2">
            <div className="flex gap-2">
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search products to add"
                className={inputClassName}
              />
              <button
                type="submit"
                disabled={searching}
                className={buttonSecondaryClassName}
              >
                {searching ? 'Searching…' : 'Search'}
              </button>
            </div>
            {results.length > 0 && (
              <ul className="flex max-h-64 flex-col overflow-y-auto rounded-md border border-neutral-200">
                {results.map((product) => (
                  <li key={product.id}>
                    <button
                      type="button"
                      onClick={() => void pick(product)}
                      className="flex w-full items-center gap-3 px-3 py-2 text-left text-sm hover:bg-neutral-50"
                    >
                      {product.image && (
                        <img
                          src={product.image}
                          alt=""
                          className="size-8 rounded object-cover"
                        />
                      )}
                      {product.name}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </form>
        )}
      </div>

      <div className="flex flex-col gap-3 rounded-md border border-neutral-200 p-3">
        <div className="flex justify-between text-sm text-neutral-600">
          <span>Regular price</span>
          <span>{formatCentsAsPHP(subtotalCents)}</span>
        </div>
        <label className="flex items-center justify-between gap-3 text-sm">
          <span className="font-medium text-neutral-900">Total price</span>
          <span className="flex items-center gap-2">
            ₱
            <input
              type="number"
              min="0"
              step="0.01"
              aria-label="Total price"
              value={customTotal ?? centsToPesos(subtotalCents)}
              onChange={(e) => setCustomTotal(e.target.value)}
              className={`${inputClassName} w-32 text-right`}
            />
          </span>
        </label>
        {lines.length > 0 && difference !== 0 && (
          <p
            className={`text-right text-xs ${difference < 0 ? 'text-green-700' : 'text-neutral-500'}`}
          >
            {difference < 0
              ? `${formatCentsAsPHP(-difference)} off the regular price`
              : `${formatCentsAsPHP(difference)} above the regular price (recorded as shipping)`}
          </p>
        )}
        {customTotal !== null && (
          <button
            type="button"
            onClick={() => setCustomTotal(null)}
            className="self-end text-xs text-neutral-500 underline"
          >
            Use regular price
          </button>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-4 text-sm">
        <label className="flex items-center gap-2">
          <input type="radio" checked={paid} onChange={() => setPaid(true)} />
          Paid
        </label>
        <label className="flex items-center gap-2">
          <input type="radio" checked={!paid} onChange={() => setPaid(false)} />
          Not paid yet
        </label>
        {paid && (
          <select
            value={paymentMethod}
            onChange={(e) =>
              setPaymentMethod(e.target.value as typeof paymentMethod)
            }
            aria-label="Payment method"
            className={`${inputClassName} w-auto`}
          >
            <option value="cash">Cash</option>
            <option value="gcash">GCash</option>
            <option value="bank_transfer">Bank transfer</option>
            <option value="other">Other</option>
          </select>
        )}
      </div>

      <label className="flex flex-col gap-1 text-sm">
        <span className="font-medium text-neutral-700">
          Notes (internal, optional)
        </span>
        <textarea
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          rows={2}
          maxLength={2000}
          placeholder="e.g. Friend of the owner"
          className={inputClassName}
        />
      </label>

      {error && <p className="text-sm text-red-600">{error}</p>}

      <div className="flex gap-2">
        <button
          type="button"
          disabled={submitting}
          onClick={() => void submit()}
          className={buttonPrimaryClassName}
        >
          {submitting
            ? 'Creating…'
            : `Create order · ${formatCentsAsPHP(totalCents)}`}
        </button>
        <button
          type="button"
          onClick={onCancel}
          className={buttonSecondaryClassName}
        >
          Cancel
        </button>
      </div>
    </Card>
  )
}
