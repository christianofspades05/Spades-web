import { useState } from 'react'
import { centsToPesos } from '#/lib/utils/money'
import { getErrorMessage } from '#/lib/utils/errors'
import { utcIsoToStoreLocalDateTimeInput } from '#/lib/utils/date-range'
import type { DiscountInput } from '#/lib/validation/admin/discounts'
import { Card } from '#/components/admin/Card'
import {
  buttonPrimaryClassName,
  inputClassName,
  labelClassName,
} from '#/components/admin/ui'
import type { Collection, Discount } from '#/types/entities'

export function DiscountForm({
  discount,
  collections,
  lockKind,
  onSubmit,
  submitLabel,
}: {
  discount?: Discount
  collections: Collection[]
  lockKind: boolean
  onSubmit: (data: DiscountInput) => Promise<void>
  submitLabel: string
}) {
  const [method, setMethod] = useState<
    'code' | 'store_sale' | 'collection_sale' | 'bundle' | 'free_gift'
  >(
    discount?.kind === 'automatic'
      ? discount.type === 'free_gift'
        ? 'free_gift'
        : discount.min_quantity != null
          ? 'bundle'
          : discount.scope === 'collection'
            ? 'collection_sale'
            : 'store_sale'
      : 'code',
  )
  const [minQuantity, setMinQuantity] = useState(discount?.min_quantity ?? 3)
  const [giftCollectionIds, setGiftCollectionIds] = useState<string[]>(
    discount?.gift_collection_ids ?? [],
  )
  // Store sales and bundle deals are both store-wide automatic discounts
  // that can exclude collections and let codes stack on top.
  const storeWide = method === 'store_sale' || method === 'bundle'
  const needsMinQuantity = method === 'bundle' || method === 'free_gift'
  const kind = method === 'code' ? 'code' : 'automatic'
  const [title, setTitle] = useState(discount?.title ?? '')
  const [code, setCode] = useState(discount?.code ?? '')
  const [discountType, setDiscountType] = useState<
    'percentage' | 'fixed_amount'
  >(discount?.type === 'fixed_amount' ? 'fixed_amount' : 'percentage')
  const [percentageValue, setPercentageValue] = useState(
    discount?.type === 'percentage' ? discount.value : 10,
  )
  const [amountPesos, setAmountPesos] = useState(
    discount?.type === 'fixed_amount' ? centsToPesos(discount.value) : 0,
  )
  const [startsAt, setStartsAt] = useState(
    discount?.starts_at
      ? utcIsoToStoreLocalDateTimeInput(discount.starts_at)
      : '',
  )
  const [endsAt, setEndsAt] = useState(
    discount?.ends_at ? utcIsoToStoreLocalDateTimeInput(discount.ends_at) : '',
  )
  const [maxUses, setMaxUses] = useState<number | ''>(discount?.max_uses ?? '')
  const [oneUsePerCustomer, setOneUsePerCustomer] = useState(
    discount?.max_uses_per_customer === 1,
  )
  const [maxDiscountedItems, setMaxDiscountedItems] = useState<number | ''>(
    discount?.max_discounted_items ?? '',
  )
  const [maxDiscountPesos, setMaxDiscountPesos] = useState<number | ''>(
    discount?.max_discount_cents != null
      ? discount.max_discount_cents / 100
      : '',
  )
  const [excludesFreeShipping, setExcludesFreeShipping] = useState(
    discount?.excludes_free_shipping ?? false,
  )
  const [stacksWithSale, setStacksWithSale] = useState(
    discount?.stacks_with_sale ?? false,
  )
  const [isActive, setIsActive] = useState(discount?.is_active ?? true)
  const [excludedCollectionIds, setExcludedCollectionIds] = useState<string[]>(
    discount?.excluded_collection_ids ?? [],
  )
  const [includedCollectionIds, setIncludedCollectionIds] = useState<string[]>(
    discount?.scope === 'collection' ? discount.scope_ids : [],
  )
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  /** One-tap preset for compensating a customer who received a reject
   *  (defective) item: a single-use ₱100-off code. Staff only edit the
   *  code (e.g. the customer's name) before saving. */
  function applyRejectCompensationTemplate() {
    const suffix = Math.random().toString(36).slice(2, 6).toUpperCase()
    setMethod('code')
    setTitle('REJECT ITEM COMPENSATION')
    setCode(`REJECT-${suffix}`)
    setDiscountType('fixed_amount')
    setAmountPesos(100)
    setMaxUses(1)
    setOneUsePerCustomer(false)
    setMaxDiscountedItems('')
    setMaxDiscountPesos('')
    setIsActive(true)
  }

  function toggleExcluded(id: string) {
    setExcludedCollectionIds((prev) =>
      prev.includes(id) ? prev.filter((c) => c !== id) : [...prev, id],
    )
  }

  function toggleGiftCollection(id: string) {
    setGiftCollectionIds((prev) =>
      prev.includes(id) ? prev.filter((c) => c !== id) : [...prev, id],
    )
  }

  function toggleIncluded(id: string) {
    setIncludedCollectionIds((prev) =>
      prev.includes(id) ? prev.filter((c) => c !== id) : [...prev, id],
    )
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault()
    setSubmitting(true)
    setError(null)
    try {
      await onSubmit({
        kind,
        scope: method === 'collection_sale' ? 'collection' : 'all',
        title,
        code: kind === 'code' ? code : undefined,
        discountType: method === 'free_gift' ? 'free_gift' : discountType,
        percentageValue:
          discountType === 'percentage' ? percentageValue : undefined,
        amountPesos: discountType === 'fixed_amount' ? amountPesos : undefined,
        startsAt: startsAt || undefined,
        endsAt: endsAt || undefined,
        maxUses: maxUses === '' ? undefined : maxUses,
        oneUsePerCustomer,
        maxDiscountedItems:
          maxDiscountedItems === '' ? undefined : maxDiscountedItems,
        maxDiscountPesos:
          discountType === 'percentage' && maxDiscountPesos !== ''
            ? maxDiscountPesos
            : undefined,
        excludesFreeShipping,
        stacksWithSale,
        minQuantity: needsMinQuantity ? minQuantity : undefined,
        giftCollectionIds: method === 'free_gift' ? giftCollectionIds : [],
        isActive,
        excludedCollectionIds:
          storeWide || method === 'free_gift' ? excludedCollectionIds : [],
        includedCollectionIds:
          method === 'collection_sale' ? includedCollectionIds : [],
      })
    } catch (err) {
      setError(getErrorMessage(err))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Card className="p-6">
      <form onSubmit={handleSubmit} className="flex flex-col gap-4">
        {!discount && (
          <div className="rounded-md border border-dashed border-neutral-300 bg-neutral-50 p-3">
            <p className="text-xs font-medium text-neutral-600">
              Quick template
            </p>
            <button
              type="button"
              onClick={applyRejectCompensationTemplate}
              className="mt-2 rounded-full border border-neutral-300 bg-white px-3 py-1.5 text-sm font-medium text-neutral-800 hover:bg-neutral-100"
            >
              Reject item compensation — ₱100 off, 1 use
            </button>
            <p className="mt-1.5 text-xs text-neutral-500">
              Fills in the form below. Change the code to the customer's name if
              you like, then click create.
            </p>
          </div>
        )}
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-medium text-neutral-700">
            Discount method
          </legend>
          <label className="flex items-start gap-2 text-sm text-neutral-700">
            <input
              type="radio"
              name="kind"
              disabled={lockKind}
              checked={method === 'code'}
              onChange={() => setMethod('code')}
              className="mt-1"
            />
            <span>
              <span className="font-medium text-neutral-900">
                Discount code
              </span>{' '}
              — customers enter a code at checkout to redeem it.
            </span>
          </label>
          <label className="flex items-start gap-2 text-sm text-neutral-700">
            <input
              type="radio"
              name="kind"
              disabled={lockKind}
              checked={method === 'store_sale'}
              onChange={() => setMethod('store_sale')}
              className="mt-1"
            />
            <span>
              <span className="font-medium text-neutral-900">Store sale</span> —
              applies automatically to the whole store, no code needed. Can
              exclude specific collections.
            </span>
          </label>
          <label className="flex items-start gap-2 text-sm text-neutral-700">
            <input
              type="radio"
              name="kind"
              disabled={lockKind}
              checked={method === 'collection_sale'}
              onChange={() => setMethod('collection_sale')}
              className="mt-1"
            />
            <span>
              <span className="font-medium text-neutral-900">
                Collection sale
              </span>{' '}
              — applies automatically, no code needed, only to products in the
              collections you pick (e.g. a clearance collection).
            </span>
          </label>
          <label className="flex items-start gap-2 text-sm text-neutral-700">
            <input
              type="radio"
              name="kind"
              disabled={lockKind}
              checked={method === 'bundle'}
              onChange={() => setMethod('bundle')}
              className="mt-1"
            />
            <span>
              <span className="font-medium text-neutral-900">Bundle deal</span>{' '}
              — buy a minimum number of items, get an extra discount
              automatically in the cart (e.g. buy 3, extra 10% off). Adds on top
              of any active store sale.
            </span>
          </label>
          <label className="flex items-start gap-2 text-sm text-neutral-700">
            <input
              type="radio"
              name="kind"
              disabled={lockKind}
              checked={method === 'free_gift'}
              onChange={() => {
                setMethod('free_gift')
                if (!discount) setMinQuantity(8)
              }}
              className="mt-1"
            />
            <span>
              <span className="font-medium text-neutral-900">Free gift</span> —
              buy a minimum number of items, then pick one free item at checkout
              from the collections you choose (e.g. buy 8, get a free item from
              Essentials).
            </span>
          </label>
        </fieldset>

        <label className={labelClassName}>
          Title
          <input
            required
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={
              kind === 'code'
                ? 'e.g. Summer10'
                : method === 'bundle'
                  ? 'e.g. Buy 3, Get Extra 10% Off'
                  : method === 'free_gift'
                    ? 'e.g. Buy 8, Get a Free Item'
                    : 'e.g. Summer Sale'
            }
            className={inputClassName}
          />
        </label>

        {kind === 'code' && (
          <label className={labelClassName}>
            Code
            <input
              required
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="e.g. SUMMER10"
              className={`${inputClassName} uppercase`}
            />
            <span className="text-xs font-normal text-neutral-500">
              What customers type at checkout. Saved in uppercase.
            </span>
          </label>
        )}

        {needsMinQuantity && (
          <label className={labelClassName}>
            Minimum items in cart
            <input
              type="number"
              min="2"
              max="50"
              required
              value={minQuantity}
              onChange={(e) => setMinQuantity(Number(e.target.value))}
              className={`${inputClassName} w-24`}
            />
            <span className="text-xs font-normal text-neutral-500">
              {method === 'free_gift'
                ? 'The customer can pick their free item'
                : 'The discount applies'}{' '}
              once the cart has at least this many items (counting quantity,
              e.g. 2 of the same shirt counts as 2). Items in excluded
              collections don't count.
            </span>
          </label>
        )}

        {method === 'free_gift' && (
          <fieldset className="flex flex-col gap-1 rounded-lg border border-neutral-200 p-4">
            <legend className="mb-1 text-sm font-medium text-neutral-900">
              Free items come from these collections
            </legend>
            {collections.length === 0 ? (
              <p className="text-sm text-neutral-500">
                No collections yet — create one first under Collections.
              </p>
            ) : (
              collections.map((collection) => (
                <label
                  key={collection.id}
                  className="flex items-center gap-2 text-sm text-neutral-700"
                >
                  <input
                    type="checkbox"
                    checked={giftCollectionIds.includes(collection.id)}
                    onChange={() => toggleGiftCollection(collection.id)}
                  />
                  {collection.name}
                </label>
              ))
            )}
            <p className="mt-1 text-xs font-normal text-neutral-500">
              Customers choose any in-stock item (and size) from these
              collections. One free item per order.
            </p>
          </fieldset>
        )}

        <div className={`flex gap-4 ${method === 'free_gift' ? 'hidden' : ''}`}>
          <label className="flex-1 text-sm font-medium text-neutral-700">
            Value
            <div className="mt-1 flex gap-2">
              <select
                value={discountType}
                onChange={(e) =>
                  setDiscountType(
                    e.target.value as 'percentage' | 'fixed_amount',
                  )
                }
                className={inputClassName}
              >
                <option value="percentage">Percentage</option>
                <option value="fixed_amount">Fixed amount</option>
              </select>
              {discountType === 'percentage' ? (
                <div className="flex items-center gap-1">
                  <input
                    type="number"
                    min="1"
                    max="100"
                    value={percentageValue}
                    onChange={(e) => setPercentageValue(Number(e.target.value))}
                    className={`${inputClassName} w-24`}
                  />
                  <span className="text-neutral-500">%</span>
                </div>
              ) : (
                <div className="flex items-center gap-1">
                  <span className="text-neutral-400">₱</span>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={amountPesos}
                    onChange={(e) => setAmountPesos(Number(e.target.value))}
                    className={`${inputClassName} w-28`}
                  />
                </div>
              )}
            </div>
          </label>
        </div>

        <div className="flex gap-4">
          <label className={`flex-1 ${labelClassName}`}>
            {kind === 'automatic' ? 'Starts' : 'Starts (optional)'}
            <input
              type="datetime-local"
              value={startsAt}
              onChange={(e) => setStartsAt(e.target.value)}
              className={inputClassName}
            />
          </label>
          <label className={`flex-1 ${labelClassName}`}>
            {kind === 'automatic' ? 'Ends' : 'Expires (optional)'}
            <input
              type="datetime-local"
              value={endsAt}
              onChange={(e) => setEndsAt(e.target.value)}
              className={inputClassName}
            />
          </label>
        </div>

        {kind === 'code' && (
          <div className="flex flex-col gap-2 rounded-lg border border-neutral-200 p-4">
            <p className="text-sm font-medium text-neutral-900">Usage limits</p>
            <label className={labelClassName}>
              Total usage limit
              <input
                type="number"
                min="1"
                value={maxUses}
                onChange={(e) =>
                  setMaxUses(
                    e.target.value === '' ? '' : Number(e.target.value),
                  )
                }
                placeholder="No limit"
                className={`${inputClassName} w-32`}
              />
              <span className="text-xs font-normal text-neutral-500">
                Leave blank for unlimited uses.
              </span>
            </label>
            <label className="flex items-center gap-2 text-sm text-neutral-700">
              <input
                type="checkbox"
                checked={oneUsePerCustomer}
                onChange={(e) => setOneUsePerCustomer(e.target.checked)}
              />
              Limit to one use per customer
            </label>
            <label className={labelClassName}>
              Limit discount to this many items (optional)
              <input
                type="number"
                min="1"
                value={maxDiscountedItems}
                onChange={(e) =>
                  setMaxDiscountedItems(
                    e.target.value === '' ? '' : Number(e.target.value),
                  )
                }
                placeholder="No limit"
                className={`${inputClassName} w-32`}
              />
              <span className="text-xs font-normal text-neutral-500">
                Only the customer's highest-priced items up to this count get
                the discount — the rest stay full price.
              </span>
            </label>
            {discountType === 'percentage' && (
              <label className={labelClassName}>
                Maximum discount, ₱ (optional)
                <input
                  type="number"
                  min="1"
                  value={maxDiscountPesos}
                  onChange={(e) =>
                    setMaxDiscountPesos(
                      e.target.value === '' ? '' : Number(e.target.value),
                    )
                  }
                  placeholder="No cap"
                  className={`${inputClassName} w-32`}
                />
                <span className="text-xs font-normal text-neutral-500">
                  Caps the total discount, e.g. 10% off up to ₱100.
                </span>
              </label>
            )}
            <label className="flex items-center gap-2 text-sm text-neutral-700">
              <input
                type="checkbox"
                checked={excludesFreeShipping}
                onChange={(e) => setExcludesFreeShipping(e.target.checked)}
              />
              Don't also give free shipping when this code is used
            </label>
          </div>
        )}

        {storeWide && (
          <label className="flex items-center gap-2 text-sm text-neutral-700">
            <input
              type="checkbox"
              checked={stacksWithSale}
              onChange={(e) => setStacksWithSale(e.target.checked)}
            />
            Allow discount codes to also apply on top of this{' '}
            {method === 'bundle' ? 'deal' : 'sale'}
          </label>
        )}
        {storeWide && (
          <p className="-mt-2 text-xs font-normal text-neutral-500">
            For promo codes like Abandoned Cart and Welcome. Off by default —
            the code just replaces this sale&apos;s price. Check this so they
            add to it instead, e.g. this 15% sale + a 10% Abandoned Cart code =
            25% off. Affiliate codes don&apos;t need this: they always work
            during a sale, adding their own &quot;during sale&quot; extra
            discount (set on the creator&apos;s page).
          </p>
        )}

        {(storeWide || method === 'free_gift') && collections.length > 0 && (
          <fieldset className="flex flex-col gap-1 rounded-lg border border-neutral-200 p-4">
            <legend className="mb-1 text-sm font-medium text-neutral-900">
              {method === 'free_gift'
                ? "Don't count items from these collections"
                : `Exclude collections from this ${method === 'bundle' ? 'deal' : 'sale'}`}
            </legend>
            {collections.map((collection) => (
              <label
                key={collection.id}
                className="flex items-center gap-2 text-sm text-neutral-700"
              >
                <input
                  type="checkbox"
                  checked={excludedCollectionIds.includes(collection.id)}
                  onChange={() => toggleExcluded(collection.id)}
                />
                {collection.name}
              </label>
            ))}
          </fieldset>
        )}

        {method === 'collection_sale' && (
          <label className="flex items-center gap-2 text-sm text-neutral-700">
            <input
              type="checkbox"
              checked={stacksWithSale}
              onChange={(e) => setStacksWithSale(e.target.checked)}
            />
            Also apply on top of an active store-wide sale
          </label>
        )}
        {method === 'collection_sale' && (
          <p className="-mt-2 text-xs font-normal text-neutral-500">
            Off by default (e.g. Clearance) — this sale's items only get its own
            rate, ignoring any store-wide sale. Check this to add the two
            together instead.
          </p>
        )}

        {method === 'collection_sale' && (
          <fieldset className="flex flex-col gap-1 rounded-lg border border-neutral-200 p-4">
            <legend className="mb-1 text-sm font-medium text-neutral-900">
              Collections on sale
            </legend>
            {collections.length === 0 ? (
              <p className="text-sm text-neutral-500">
                No collections yet — create one first under Collections.
              </p>
            ) : (
              collections.map((collection) => (
                <label
                  key={collection.id}
                  className="flex items-center gap-2 text-sm text-neutral-700"
                >
                  <input
                    type="checkbox"
                    checked={includedCollectionIds.includes(collection.id)}
                    onChange={() => toggleIncluded(collection.id)}
                  />
                  {collection.name}
                </label>
              ))
            )}
          </fieldset>
        )}

        <label className="flex items-center gap-2 text-sm font-medium text-neutral-700">
          <input
            type="checkbox"
            checked={isActive}
            onChange={(e) => setIsActive(e.target.checked)}
          />
          Active
        </label>

        {error && <p className="text-sm text-red-600">{error}</p>}
        <button
          type="submit"
          disabled={submitting}
          className={buttonPrimaryClassName}
        >
          {submitting ? 'Saving…' : submitLabel}
        </button>
      </form>
    </Card>
  )
}
