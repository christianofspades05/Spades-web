import { describe, expect, it } from 'vitest'
import {
  buildBuyerReturnParts,
  buildRtsParts,
  filterParcels,
  filterParcelsByKind,
  groupParcelsByDate,
  isLegacyParcelCheck,
  isRtsOrder,
  matchesParcelSearch,
  parcelOutcomeFromItems,
  progressByDay,
  shiftDateKey,
  summarizeParcels,
} from './returned-items'
import type {
  OrderLineInput,
  ReturnedParcel,
  ReturnedParcelOutcome,
} from './returned-items'
import {
  getReturnedItemsSchema,
  setReturnedItemCheckSchema,
  setReturnedParcelCheckSchema,
} from '#/lib/validation/admin/returned-items'

function parcel(
  overrides: Partial<ReturnedParcel> & Pick<ReturnedParcel, 'key'>,
): ReturnedParcel {
  return {
    orderId: overrides.key,
    orderNumber: overrides.key,
    kind: 'rts',
    source: 'storefront',
    customerName: 'A',
    items: [],
    trackingNumber: null,
    carrier: null,
    returnTrackingNumber: null,
    returnCarrier: null,
    reason: 'Failed delivery',
    returnedAt: '2026-12-26T02:00:00.000Z',
    dateKey: '2026-12-26',
    valueCents: 1000,
    check: null,
    scanned: false,
    ...overrides,
  }
}

const check = (outcome: ReturnedParcelOutcome | null) => ({
  outcome,
  note: null,
  checkedAt: null,
  checkedByName: null,
})

describe('isRtsOrder', () => {
  it('matches storefront failed deliveries and TikTok delivery failures', () => {
    expect(
      isRtsOrder({
        status: 'cancelled',
        cancellation_reason: 'failed_delivery',
        cancellation_detail: null,
      }),
    ).toBe(true)
    expect(
      isRtsOrder({
        status: 'cancelled',
        cancellation_reason: 'platform_cancelled',
        cancellation_detail: 'Package delivery failed',
      }),
    ).toBe(true)
  })

  it('ignores other cancels and orders that are no longer cancelled', () => {
    expect(
      isRtsOrder({
        status: 'cancelled',
        cancellation_reason: 'platform_cancelled',
        cancellation_detail: 'Buyer changed mind',
      }),
    ).toBe(false)
    expect(
      isRtsOrder({
        status: 'cancelled',
        cancellation_reason: 'customer_request',
        cancellation_detail: 'Package delivery failed',
      }),
    ).toBe(false)
    expect(
      isRtsOrder({
        status: 'paid',
        cancellation_reason: 'failed_delivery',
        cancellation_detail: null,
      }),
    ).toBe(false)
  })
})

describe('summarizeParcels / filterParcels', () => {
  const parcels = [
    parcel({ key: 'a', check: check('received'), valueCents: 100 }),
    parcel({ key: 'b', check: check('no_parcel'), valueCents: 200 }),
    parcel({ key: 'c', check: null, valueCents: 300 }),
    parcel({ key: 'd', check: check(null), valueCents: 400 }),
    parcel({ key: 'e', check: check('missing_items'), valueCents: 500 }),
    parcel({ key: 'f', check: check('wrong_items'), valueCents: 600 }),
  ]

  it('counts a note-only check as still missing and issues as checked', () => {
    expect(summarizeParcels(parcels)).toEqual({
      expected: 6,
      checked: 4,
      received: 1,
      missingItems: 1,
      wrongItems: 1,
      noParcel: 1,
      missing: 2,
      missingValueCents: 700,
    })
  })

  it('filters issues', () => {
    expect(filterParcels(parcels, 'issues').map((p) => p.key)).toEqual([
      'e',
      'f',
    ])
  })

  it('filters missing vs checked', () => {
    expect(filterParcels(parcels, 'missing').map((p) => p.key)).toEqual([
      'c',
      'd',
    ])
    expect(filterParcels(parcels, 'received').map((p) => p.key)).toEqual([
      'a',
      'b',
      'e',
      'f',
    ])
    expect(filterParcels(parcels, 'all')).toHaveLength(6)
  })
})

describe('groupParcelsByDate', () => {
  it('puts newest day first and each day in arrival order', () => {
    const groups = groupParcelsByDate([
      parcel({
        key: 'x',
        dateKey: '2026-12-24',
        returnedAt: '2026-12-24T05:00:00Z',
      }),
      parcel({
        key: 'y',
        dateKey: '2026-12-26',
        returnedAt: '2026-12-26T09:00:00Z',
      }),
      parcel({
        key: 'z',
        dateKey: '2026-12-26',
        returnedAt: '2026-12-26T01:00:00Z',
      }),
    ])
    expect(groups.map((g) => g.dateKey)).toEqual(['2026-12-26', '2026-12-24'])
    expect(groups[0].parcels.map((p) => p.key)).toEqual(['z', 'y'])
  })
})

describe('shiftDateKey', () => {
  it('crosses month and year boundaries', () => {
    expect(shiftDateKey('2026-12-31', 1)).toBe('2027-01-01')
    expect(shiftDateKey('2026-03-01', -1)).toBe('2026-02-28')
  })
})

const line = (id: string, overrides: Partial<OrderLineInput> = {}) => ({
  id,
  order_id: 'o1',
  product_name_snapshot: `Tee ${id}`,
  variant_label_snapshot: 'M',
  quantity: 2,
  line_total_cents: 50000,
  ...overrides,
})

describe('buildBuyerReturnParts', () => {
  it('folds several SKU rows into one parcel', () => {
    const lines = new Map([
      ['l1', line('l1')],
      ['l2', line('l2', { variant_label_snapshot: 'L' })],
    ])
    const parts = buildBuyerReturnParts(
      [
        {
          id: 'r1',
          order_id: 'o1',
          order_item_id: 'l1',
          reason: 'Wrong size',
          quantity: 1,
          refund_amount_cents: 25000,
          resolved_at: '2026-12-26T06:00:00Z',
        },
        {
          return_tracking_number: '672127502109',
          return_carrier: 'J&T Express',
          id: 'r2',
          order_id: 'o1',
          order_item_id: 'l2',
          reason: 'Wrong size',
          quantity: 2,
          refund_amount_cents: 50000,
          resolved_at: '2026-12-26T03:00:00Z',
        },
        {
          id: 'r3',
          order_id: 'o1',
          order_item_id: null,
          reason: 'Damaged',
          quantity: 1,
          refund_amount_cents: null,
          resolved_at: '2026-12-26T04:00:00Z',
        },
      ],
      lines,
      new Map([['l2', 1]]),
    )
    expect(parts.valueCents).toBe(75000)
    expect(parts.returnedAt).toBe('2026-12-26T03:00:00Z')
    expect(parts.reason).toBe('Wrong size · Damaged')
    expect(parts.returnTrackingNumber).toBe('672127502109')
    expect(parts.returnCarrier).toBe('J&T Express')
    expect(parts.items).toEqual([
      {
        orderItemId: 'l1',
        name: 'Tee l1',
        variant: 'M',
        quantity: 1,
        missingQuantity: 0,
        check: null,
      },
      {
        orderItemId: 'l2',
        name: 'Tee l2',
        variant: 'L',
        quantity: 2,
        missingQuantity: 1,
        check: null,
      },
      {
        orderItemId: null,
        name: 'Item not matched (see order)',
        variant: null,
        quantity: 1,
        missingQuantity: 0,
        check: null,
      },
    ])
  })
})

describe('buildRtsParts', () => {
  it('lists every line and values the goods, not shipping', () => {
    const parts = buildRtsParts(
      [line('l1'), line('l2', { quantity: 1, line_total_cents: 30000 })],
      new Map([['l1', 2]]),
    )
    expect(parts.valueCents).toBe(80000)
    expect(parts.returnTrackingNumber).toBeNull()
    expect(parts.items.map((i) => [i.quantity, i.missingQuantity])).toEqual([
      [2, 2],
      [1, 0],
    ])
  })
})

describe('validation', () => {
  it('rejects reversed and too-long ranges', () => {
    expect(
      getReturnedItemsSchema.safeParse({ from: '2026-12-26', to: '2026-12-26' })
        .success,
    ).toBe(true)
    expect(
      getReturnedItemsSchema.safeParse({ from: '2026-12-27', to: '2026-12-26' })
        .success,
    ).toBe(false)
    expect(
      getReturnedItemsSchema.safeParse({ from: '2026-01-01', to: '2026-12-26' })
        .success,
    ).toBe(false)
  })

  it('requires something to save and blanks an empty note', () => {
    const base = {
      orderId: '00000000-0000-4000-8000-000000000000',
      kind: 'rts' as const,
    }
    expect(setReturnedParcelCheckSchema.safeParse(base).success).toBe(false)
    expect(
      setReturnedParcelCheckSchema.parse({ ...base, note: '   ' }).note,
    ).toBeNull()
    expect(
      setReturnedParcelCheckSchema.parse({ ...base, outcome: null }).outcome,
    ).toBeNull()
    expect(
      setReturnedParcelCheckSchema.safeParse({ ...base, outcome: 'lost' })
        .success,
    ).toBe(false)
  })

  it('needs missing units for missing_items and a note for wrong_items', () => {
    const base = {
      orderId: '00000000-0000-4000-8000-000000000000',
      kind: 'rts' as const,
    }
    const line = '11111111-1111-4111-8111-111111111111'
    expect(
      setReturnedParcelCheckSchema.safeParse({
        ...base,
        outcome: 'missing_items',
      }).success,
    ).toBe(false)
    expect(
      setReturnedParcelCheckSchema.safeParse({
        ...base,
        outcome: 'missing_items',
        missingItems: [{ orderItemId: line, quantityMissing: 0 }],
      }).success,
    ).toBe(false)
    expect(
      setReturnedParcelCheckSchema.safeParse({
        ...base,
        outcome: 'missing_items',
        missingItems: [{ orderItemId: line, quantityMissing: 1 }],
      }).success,
    ).toBe(true)
    expect(
      setReturnedParcelCheckSchema.safeParse({
        ...base,
        outcome: 'received',
        missingItems: [{ orderItemId: line, quantityMissing: 1 }],
      }).success,
    ).toBe(false)
    expect(
      setReturnedParcelCheckSchema.safeParse({
        ...base,
        outcome: 'wrong_items',
        note: '  ',
      }).success,
    ).toBe(false)
    expect(
      setReturnedParcelCheckSchema.safeParse({
        ...base,
        outcome: 'wrong_items',
        note: 'Black M instead of white L',
      }).success,
    ).toBe(true)
  })
})

describe('search and type filter', () => {
  const p = parcel({
    key: 'k',
    orderNumber: 'SPD-29300',
    customerName: 'T***ha B***ista',
    trackingNumber: 'JT0029992386739',
    reason: 'Did not receive parcel',
    items: [
      {
        orderItemId: 'line-1',
        name: 'Last Shot Boxy Crop Tee',
        variant: 'XL',
        quantity: 1,
        missingQuantity: 0,
        check: null,
      },
    ],
    check: {
      outcome: null,
      note: 'Courier says RTS',
      checkedAt: null,
      checkedByName: null,
    },
  })

  it('finds a parcel by its return tracking number', () => {
    expect(
      matchesParcelSearch(
        { ...p, returnTrackingNumber: '672127502109' },
        '6721275',
      ),
    ).toBe(true)
  })

  it('matches every word anywhere, case-insensitively', () => {
    expect(matchesParcelSearch(p, '')).toBe(true)
    expect(matchesParcelSearch(p, '29300')).toBe(true)
    expect(matchesParcelSearch(p, 'jt00299 xl')).toBe(true)
    expect(matchesParcelSearch(p, 'boxy  crop')).toBe(true)
    expect(matchesParcelSearch(p, 'courier')).toBe(true)
    expect(matchesParcelSearch(p, 'boxy hoodie')).toBe(false)
  })

  it('filters by return type', () => {
    const list = [
      parcel({ key: 'a', kind: 'rts' }),
      parcel({ key: 'b', kind: 'buyer_return' }),
    ]
    expect(filterParcelsByKind(list, 'all')).toHaveLength(2)
    expect(filterParcelsByKind(list, 'rts').map((x) => x.key)).toEqual(['a'])
    expect(filterParcelsByKind(list, 'buyer_return').map((x) => x.key)).toEqual(
      ['b'],
    )
  })
})

describe('per-item checks', () => {
  const received = { outcome: 'received' as const }
  it('is open until every matched item is checked', () => {
    expect(
      parcelOutcomeFromItems([
        { orderItemId: 'a', check: received },
        { orderItemId: 'b', check: null },
      ]),
    ).toBeNull()
    expect(parcelOutcomeFromItems([])).toBeNull()
  })
  it('takes the worst item outcome, ignoring unmatched rows', () => {
    expect(
      parcelOutcomeFromItems([
        { orderItemId: 'a', check: received },
        { orderItemId: null, check: null },
      ]),
    ).toBe('received')
    expect(
      parcelOutcomeFromItems([
        { orderItemId: 'a', check: received },
        { orderItemId: 'b', check: { outcome: 'missing' } },
      ]),
    ).toBe('missing_items')
    expect(
      parcelOutcomeFromItems([
        { orderItemId: 'a', check: { outcome: 'wrong' } },
        { orderItemId: 'b', check: { outcome: 'missing' } },
      ]),
    ).toBe('wrong_items')
  })
  it('spots parcels ticked as a whole before per-item checks', () => {
    const items = [
      {
        orderItemId: 'a',
        name: 'Tee',
        variant: null,
        quantity: 1,
        missingQuantity: 0,
        check: null,
      },
    ]
    const old = {
      outcome: 'received' as const,
      note: null,
      checkedAt: null,
      checkedByName: null,
    }
    expect(isLegacyParcelCheck({ items, check: old })).toBe(true)
    expect(
      isLegacyParcelCheck({ items, check: { ...old, outcome: 'no_parcel' } }),
    ).toBe(false)
    expect(isLegacyParcelCheck({ items, check: null })).toBe(false)
  })
  it('validates an item check', () => {
    const base = {
      orderId: '11111111-1111-4111-8111-111111111111',
      kind: 'rts' as const,
      orderItemId: '22222222-2222-4222-8222-222222222222',
    }
    expect(
      setReturnedItemCheckSchema.safeParse({ ...base, outcome: 'received' })
        .success,
    ).toBe(true)
    expect(
      setReturnedItemCheckSchema.safeParse({ ...base, outcome: 'missing' })
        .success,
    ).toBe(false)
    expect(
      setReturnedItemCheckSchema.safeParse({ ...base, outcome: 'wrong' })
        .success,
    ).toBe(false)
    expect(
      setReturnedItemCheckSchema.safeParse({
        ...base,
        outcome: 'received',
        quantityMissing: 1,
      }).success,
    ).toBe(false)
    expect(
      setReturnedItemCheckSchema.safeParse({ ...base, outcome: null }).success,
    ).toBe(true)
  })
})

describe('progressByDay', () => {
  it('counts checked/expected per day, keeping empty days', () => {
    const checked = {
      outcome: 'received' as const,
      note: null,
      checkedAt: null,
      checkedByName: null,
    }
    expect(
      progressByDay(
        [
          { dateKey: '2026-12-30', check: null },
          { dateKey: '2026-12-30', check: checked },
          { dateKey: '2026-12-29', check: checked },
          { dateKey: '2026-11-01', check: null },
        ],
        ['2026-12-30', '2026-12-29', '2026-12-28'],
      ),
    ).toEqual([
      { dateKey: '2026-12-30', expected: 2, checked: 1 },
      { dateKey: '2026-12-29', expected: 1, checked: 1 },
      { dateKey: '2026-12-28', expected: 0, checked: 0 },
    ])
  })
})

describe('isRtsOrder: Shopee cancelled after shipping', () => {
  const shopee = {
    source: 'shopee',
    status: 'cancelled',
    cancellation_reason: 'platform_cancelled' as const,
    cancellation_detail: null,
  }
  it('is a failed delivery only when it had shipped first', () => {
    expect(isRtsOrder(shopee, true)).toBe(true)
    expect(isRtsOrder(shopee, false)).toBe(false)
    expect(isRtsOrder(shopee)).toBe(false)
  })
  it('leaves other cancellations alone', () => {
    expect(isRtsOrder({ ...shopee, source: 'storefront' }, true)).toBe(false)
    expect(
      isRtsOrder({ ...shopee, cancellation_reason: 'customer_request' }, true),
    ).toBe(false)
  })
})
