// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { MarketplaceConnection } from '#/types/entities'

const { mockCallShopeeApi } = vi.hoisted(() => ({
  mockCallShopeeApi: vi.fn(),
}))

vi.mock('./client', () => ({
  callShopeeApi: mockCallShopeeApi,
  callShopeeApiMultipart: vi.fn(),
  buildAuthorizationUrl: vi.fn(),
  exchangeAuthCode: vi.fn(),
  refreshAccessToken: vi.fn(),
}))

function fakeConnection(): MarketplaceConnection {
  return {
    id: 'conn-1',
    marketplace: 'shopee',
    status: 'active',
    access_token_encrypted: 'token',
    refresh_token_encrypted: 'refresh',
    external_shop_id: 'shop-1',
    token_expires_at: new Date(Date.now() + 3600_000).toISOString(),
    inventory_sync_enabled: true,
    price_sync_enabled: true,
    price_markup_percent: 0,
  } as unknown as MarketplaceConnection
}

/** Routes each mocked Shopee call by path, tracking call counts per
 *  order_sn for the two enrichment endpoints — same philosophy as
 *  sync-engine.test.ts's fakeAdmin: a real per-call-site counter, not just
 *  a final-result assertion, so the skip logic itself is verified. */
function setupShopeeApi(orderSns: string[]) {
  const incomeCallsByOrderSn: Record<string, number> = {}
  const trackingCallsByOrderSn: Record<string, number> = {}

  mockCallShopeeApi.mockImplementation(
    async ({
      path,
      query,
    }: {
      path: string
      query?: Record<string, string>
    }) => {
      if (path === '/api/v2/order/get_order_list') {
        return {
          order_list: orderSns.map((order_sn) => ({ order_sn })),
          more: false,
          next_cursor: '',
        }
      }
      if (path === '/api/v2/order/get_order_detail') {
        const batch = (query?.order_sn_list ?? '').split(',').filter(Boolean)
        return {
          order_list: batch.map((order_sn) => ({
            order_sn,
            order_status: 'TO_SHIP',
            create_time: 1700000000,
            total_amount: 100,
            item_list: [],
            package_list: [],
          })),
        }
      }
      if (path === '/api/v2/logistics/get_tracking_number') {
        const orderSn = query?.order_sn ?? ''
        trackingCallsByOrderSn[orderSn] =
          (trackingCallsByOrderSn[orderSn] ?? 0) + 1
        return { tracking_number: 'TRACK123' }
      }
      if (path === '/api/v2/payment/get_escrow_detail') {
        const orderSn = query?.order_sn ?? ''
        incomeCallsByOrderSn[orderSn] = (incomeCallsByOrderSn[orderSn] ?? 0) + 1
        return { order_income: { commission_fee: 5 } }
      }
      throw new Error(`Unexpected Shopee path in test: ${path}`)
    },
  )

  return { incomeCallsByOrderSn, trackingCallsByOrderSn }
}

async function freshAdapter() {
  vi.resetModules()
  const mod = await import('./adapter')
  return mod.shopeeAdapter
}

describe('shopeeAdapter.pullOrders — skip fetchOrderIncome for already-imported orders', () => {
  beforeEach(() => {
    mockCallShopeeApi.mockReset()
  })

  it('NEW ORDER: fetchOrderIncome is called', async () => {
    const adapter = await freshAdapter()
    const { incomeCallsByOrderSn } = setupShopeeApi(['SN-NEW'])

    await adapter.pullOrders(fakeConnection(), new Date(0), {
      filterExistingExternalOrderIds: async () => new Set(),
    })

    expect(incomeCallsByOrderSn['SN-NEW']).toBe(1)
  })

  it('EXISTING ORDER: fetchOrderIncome is NOT called', async () => {
    const adapter = await freshAdapter()
    const { incomeCallsByOrderSn } = setupShopeeApi(['SN-EXISTING'])

    await adapter.pullOrders(fakeConnection(), new Date(0), {
      filterExistingExternalOrderIds: async () => new Set(['SN-EXISTING']),
    })

    expect(incomeCallsByOrderSn['SN-EXISTING']).toBeUndefined()
  })

  it('MIXED BATCH: income fetched only for the new order', async () => {
    const adapter = await freshAdapter()
    const { incomeCallsByOrderSn } = setupShopeeApi(['SN-NEW', 'SN-EXISTING'])

    await adapter.pullOrders(fakeConnection(), new Date(0), {
      filterExistingExternalOrderIds: async () => new Set(['SN-EXISTING']),
    })

    expect(incomeCallsByOrderSn['SN-NEW']).toBe(1)
    expect(incomeCallsByOrderSn['SN-EXISTING']).toBeUndefined()
  })

  it('REPEATED LOOKBACK: the same existing order across two consecutive polls never triggers an income fetch', async () => {
    const adapter = await freshAdapter()
    const { incomeCallsByOrderSn } = setupShopeeApi(['SN-EXISTING'])
    const filterExistingExternalOrderIds = async () => new Set(['SN-EXISTING'])

    await adapter.pullOrders(fakeConnection(), new Date(0), {
      filterExistingExternalOrderIds,
    })
    await adapter.pullOrders(fakeConnection(), new Date(0), {
      filterExistingExternalOrderIds,
    })

    expect(incomeCallsByOrderSn['SN-EXISTING']).toBeUndefined()
  })

  it('BATCH EXISTENCE LOOKUP: the callback is invoked once per pullOrders call, not once per order_sn', async () => {
    const adapter = await freshAdapter()
    setupShopeeApi(['SN-1', 'SN-2', 'SN-3'])
    const filterExistingExternalOrderIds = vi.fn(async (ids: string[]) => {
      expect(ids).toEqual(['SN-1', 'SN-2', 'SN-3'])
      return new Set<string>()
    })

    await adapter.pullOrders(fakeConnection(), new Date(0), {
      filterExistingExternalOrderIds,
    })

    expect(filterExistingExternalOrderIds).toHaveBeenCalledTimes(1)
  })

  it('LOOKUP FAILURE: a throwing callback falls back to fetching income for every order (old behavior)', async () => {
    const adapter = await freshAdapter()
    const { incomeCallsByOrderSn } = setupShopeeApi(['SN-A', 'SN-B'])

    const result = await adapter.pullOrders(fakeConnection(), new Date(0), {
      filterExistingExternalOrderIds: async () => {
        throw new Error('Supabase unavailable')
      },
    })

    expect(incomeCallsByOrderSn['SN-A']).toBe(1)
    expect(incomeCallsByOrderSn['SN-B']).toBe(1)
    expect(result).toHaveLength(2)
  })

  it('no options at all (caller omits it entirely) also falls back to fetching income for every order', async () => {
    const adapter = await freshAdapter()
    const { incomeCallsByOrderSn } = setupShopeeApi(['SN-NO-OPTIONS'])

    await adapter.pullOrders(fakeConnection(), new Date(0))

    expect(incomeCallsByOrderSn['SN-NO-OPTIONS']).toBe(1)
  })

  it('TRACKING: unchanged — still fetched for every order with a package, regardless of existing/new status', async () => {
    const adapter = await freshAdapter()
    const { trackingCallsByOrderSn } = setupShopeeApi([
      'SN-EXISTING-WITH-PACKAGE',
    ])
    mockCallShopeeApi.mockImplementation(
      async ({
        path,
        query,
      }: {
        path: string
        query?: Record<string, string>
      }) => {
        if (path === '/api/v2/order/get_order_list') {
          return {
            order_list: [{ order_sn: 'SN-EXISTING-WITH-PACKAGE' }],
            more: false,
            next_cursor: '',
          }
        }
        if (path === '/api/v2/order/get_order_detail') {
          return {
            order_list: [
              {
                order_sn: 'SN-EXISTING-WITH-PACKAGE',
                order_status: 'SHIPPED',
                create_time: 1700000000,
                total_amount: 100,
                item_list: [],
                package_list: [
                  { package_number: 'PKG-1', shipping_carrier: 'J&T' },
                ],
              },
            ],
          }
        }
        if (path === '/api/v2/logistics/get_tracking_number') {
          const orderSn = query?.order_sn ?? ''
          trackingCallsByOrderSn[orderSn] =
            (trackingCallsByOrderSn[orderSn] ?? 0) + 1
          return { tracking_number: 'TRACK-EXISTING' }
        }
        if (path === '/api/v2/payment/get_escrow_detail') {
          throw new Error('should not be called for an existing order')
        }
        throw new Error(`Unexpected Shopee path in test: ${path}`)
      },
    )

    await adapter.pullOrders(fakeConnection(), new Date(0), {
      filterExistingExternalOrderIds: async () =>
        new Set(['SN-EXISTING-WITH-PACKAGE']),
    })

    // Tracking is fetched exactly as before this optimization — untouched
    // by whether the order is new or already imported.
    expect(trackingCallsByOrderSn['SN-EXISTING-WITH-PACKAGE']).toBe(1)
  })
})

describe('shopeeAdapter.pullOrders — invoice-pending orders', () => {
  beforeEach(() => {
    mockCallShopeeApi.mockReset()
  })

  it('an order absent from get_order_list is still pulled in via get_pending_buyer_invoice_order_list', async () => {
    const adapter = await freshAdapter()
    mockCallShopeeApi.mockImplementation(
      async ({
        path,
        query,
      }: {
        path: string
        query?: Record<string, string>
      }) => {
        if (path === '/api/v2/order/get_order_list') {
          // Empty — this order never shows up in the normal time-windowed
          // listing at all while it's stuck awaiting an invoice upload.
          return { order_list: [], more: false, next_cursor: '' }
        }
        if (path === '/api/v2/order/get_pending_buyer_invoice_order_list') {
          return {
            order_sn_list: ['SN-PENDING-INVOICE'],
            more: false,
            next_cursor: '',
          }
        }
        if (path === '/api/v2/order/get_order_detail') {
          const batch = (query?.order_sn_list ?? '').split(',').filter(Boolean)
          return {
            order_list: batch.map((order_sn) => ({
              order_sn,
              order_status: 'INVOICE_PENDING',
              create_time: 1700000000,
              total_amount: 100,
              item_list: [],
              package_list: [],
            })),
          }
        }
        if (path === '/api/v2/payment/get_escrow_detail') {
          return { order_income: {} }
        }
        throw new Error(`Unexpected Shopee path in test: ${path}`)
      },
    )

    const result = await adapter.pullOrders(fakeConnection(), new Date(0), {
      filterExistingExternalOrderIds: async () => new Set(),
    })

    expect(result).toHaveLength(1)
    expect((result[0] as { order_sn: string }).order_sn).toBe(
      'SN-PENDING-INVOICE',
    )
  })

  it("a failing get_pending_buyer_invoice_order_list call doesn't break the rest of the pull", async () => {
    const adapter = await freshAdapter()
    const { incomeCallsByOrderSn } = setupShopeeApi(['SN-NORMAL'])
    const baseImplementation = mockCallShopeeApi.getMockImplementation()!
    mockCallShopeeApi.mockImplementation(async (args) => {
      if (args.path === '/api/v2/order/get_pending_buyer_invoice_order_list') {
        throw new Error('endpoint not available for this shop')
      }
      return baseImplementation(args)
    })

    const result = await adapter.pullOrders(fakeConnection(), new Date(0), {
      filterExistingExternalOrderIds: async () => new Set(),
    })

    expect(result).toHaveLength(1)
    expect(incomeCallsByOrderSn['SN-NORMAL']).toBe(1)
  })
})

describe('shopeeAdapter.refreshPlatformFees', () => {
  beforeEach(() => {
    mockCallShopeeApi.mockReset()
  })

  it('maps every known escrow fee field, including the Ads Sales Top Up Fee', async () => {
    const adapter = await freshAdapter()
    mockCallShopeeApi.mockImplementation(async ({ path }: { path: string }) => {
      if (path === '/api/v2/payment/get_escrow_detail') {
        return {
          order_income: {
            commission_fee: 67,
            service_fee: 47,
            seller_transaction_fee: 14,
            withholding_tax: 2.21,
            ads_escrow_top_up_fee_or_technical_support_fee: 13,
          },
        }
      }
      throw new Error(`Unexpected Shopee path in test: ${path}`)
    })

    const fees = await adapter.refreshPlatformFees!(fakeConnection(), 'SN-123')

    expect(fees).toEqual([
      { label: 'Commission fee', amountCents: 6700 },
      { label: 'Service fee', amountCents: 4700 },
      { label: 'Transaction fee', amountCents: 1400 },
      { label: 'Withholding tax', amountCents: 221 },
      { label: 'Ads sales top up fee', amountCents: 1300 },
    ])
  })

  it('returns null when Shopee has no payout calculated yet for this order', async () => {
    const adapter = await freshAdapter()
    mockCallShopeeApi.mockImplementation(async () => ({}))

    const fees = await adapter.refreshPlatformFees!(fakeConnection(), 'SN-123')

    expect(fees).toBeNull()
  })

  it('omits a fee line entirely when its amount is zero/absent, rather than showing ₱0', async () => {
    const adapter = await freshAdapter()
    mockCallShopeeApi.mockImplementation(async () => ({
      order_income: { commission_fee: 67 },
    }))

    const fees = await adapter.refreshPlatformFees!(fakeConnection(), 'SN-123')

    expect(fees).toEqual([{ label: 'Commission fee', amountCents: 6700 }])
  })
})

describe('shopeeAdapter.updatePrice — Self Pick-up price cap', () => {
  const selfPickupError = new Error(
    'Shopee API call failed (/api/v2/product/update_price): {"error":"product.error_update_price_fail","response":{"failure_list":[{"model_id":149056272384,"failed_reason":"The max price of the product is over max limit. Channel detail:  Shopee Self Pick-up"}]}}',
  )

  beforeEach(() => {
    mockCallShopeeApi.mockReset()
  })

  function pushedPrices(): number[] {
    return mockCallShopeeApi.mock.calls.map((call) => {
      const [opts] = call as [
        { body: { price_list: { original_price: number }[] } },
      ]
      return opts.body.price_list[0].original_price
    })
  }

  it('sends the full price when Shopee accepts it', async () => {
    const { shopeeAdapter } = await import('./adapter')
    mockCallShopeeApi.mockResolvedValue({})
    await shopeeAdapter.updatePrice!(fakeConnection(), '1', '2', 205_875)
    expect(pushedPrices()).toEqual([2058.75])
  })

  it('falls back to ₱2,000 when Self Pick-up rejects the price', async () => {
    const { shopeeAdapter, SHOPEE_SELF_PICKUP_MAX_PRICE_CENTS } =
      await import('./adapter')
    expect(SHOPEE_SELF_PICKUP_MAX_PRICE_CENTS).toBe(200_000)
    mockCallShopeeApi
      .mockRejectedValueOnce(selfPickupError)
      .mockResolvedValueOnce({})
    await shopeeAdapter.updatePrice!(fakeConnection(), '1', '2', 205_875)
    expect(pushedPrices()).toEqual([2058.75, 2000])
  })

  it('still fails on any other error (e.g. a stale model id)', async () => {
    const { shopeeAdapter } = await import('./adapter')
    mockCallShopeeApi.mockRejectedValue(
      new Error('Shopee API call failed: model ID not exist in sku'),
    )
    await expect(
      shopeeAdapter.updatePrice!(fakeConnection(), '1', '2', 205_875),
    ).rejects.toThrow('model ID not exist')
    expect(pushedPrices()).toEqual([2058.75])
  })

  it('does not retry when the price is already at or under ₱2,000', async () => {
    const { shopeeAdapter } = await import('./adapter')
    mockCallShopeeApi.mockRejectedValue(selfPickupError)
    await expect(
      shopeeAdapter.updatePrice!(fakeConnection(), '1', '2', 199_000),
    ).rejects.toThrow('Self Pick-up')
    expect(pushedPrices()).toEqual([1990])
  })
})

describe('shopeeAdapter.pullOrders — invoice-pending lookup is bounded', () => {
  beforeEach(() => {
    mockCallShopeeApi.mockReset()
  })

  it('stops paging when Shopee keeps saying "more" with the same cursor', async () => {
    const { shopeeAdapter } = await import('./adapter')
    let pendingCalls = 0
    mockCallShopeeApi.mockImplementation(async ({ path }: { path: string }) => {
      if (path === '/api/v2/order/get_order_list') {
        return { order_list: [], more: false, next_cursor: '' }
      }
      if (path === '/api/v2/order/get_pending_buyer_invoice_order_list') {
        pendingCalls += 1
        return { order_sn_list: [], more: true, next_cursor: 'same' }
      }
      throw new Error(`unexpected ${path}`)
    })
    const orders = await shopeeAdapter.pullOrders(
      fakeConnection(),
      new Date(Date.now() - 15 * 60_000),
    )
    expect(orders).toEqual([])
    expect(pendingCalls).toBe(2)
  })

  it('caps the number of pages even with fresh cursors', async () => {
    const { shopeeAdapter } = await import('./adapter')
    let pendingCalls = 0
    mockCallShopeeApi.mockImplementation(async ({ path }: { path: string }) => {
      if (path === '/api/v2/order/get_order_list') {
        return { order_list: [], more: false, next_cursor: '' }
      }
      pendingCalls += 1
      return {
        order_sn_list: [],
        more: true,
        next_cursor: `c${pendingCalls}`,
      }
    })
    await shopeeAdapter.pullOrders(
      fakeConnection(),
      new Date(Date.now() - 15 * 60_000),
    )
    expect(pendingCalls).toBe(5)
  })
})

describe('shopeeAdapter returns', () => {
  beforeEach(() => mockCallShopeeApi.mockReset())

  it('pulls by last update, so a return that completes later is re-read', async () => {
    const { shopeeAdapter } = await import('./adapter')
    mockCallShopeeApi.mockResolvedValue({ return: [], more: false })
    const since = new Date(Date.now() - 2 * 86_400_000)
    await shopeeAdapter.pullReturns(fakeConnection(), since)
    const query = mockCallShopeeApi.mock.calls[0][0].query
    expect(query.update_time_from).toBe(
      String(Math.floor(since.getTime() / 1000)),
    )
    expect(query.create_time_from).toBeUndefined()
  })

  it('maps ACCEPTED to a finished refund dated by Shopee, with the return waybill', async () => {
    const { shopeeAdapter } = await import('./adapter')
    const [row] = shopeeAdapter.mapReturnToInternalFormat({
      return_sn: '26121705XTBC4B5',
      order_sn: '2612161Y4CMTJN',
      create_time: 1797505696,
      update_time: 1798218283,
      status: 'ACCEPTED',
      reason: 'CHANGE_MIND',
      refund_amount: 953,
      tracking_number: 'PH268214521714M',
      item: [{ item_id: 1, model_id: 2, amount: 1 }],
    })
    expect(row.status).toBe('refunded')
    expect(row.resolvedAt).toBe(new Date(1798218283 * 1000).toISOString())
    expect(row.returnTrackingNumber).toBe('PH268214521714M')
    expect(row.refundAmountCents).toBe(95300)
  })

  it('treats PROCESSING as on its way back and CANCELLED as rejected', async () => {
    const { shopeeAdapter } = await import('./adapter')
    const map = (status: string) =>
      shopeeAdapter.mapReturnToInternalFormat({
        return_sn: 'r',
        order_sn: 'o',
        create_time: 1,
        update_time: 2,
        status,
        item: [{ item_id: 1 }],
      })[0]
    expect(map('PROCESSING').status).toBe('approved')
    expect(map('PROCESSING').resolvedAt).toBeNull()
    expect(map('CANCELLED').status).toBe('rejected')
    expect(map('REQUESTED').status).toBe('requested')
  })
})
