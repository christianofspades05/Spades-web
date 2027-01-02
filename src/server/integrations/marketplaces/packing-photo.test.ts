import { beforeEach, describe, expect, it, vi } from 'vitest'

type Row = {
  status: string
  text_message_id: string | null
  image_message_id: string | null
  attempted_at: string
  error?: string | null
}
const state: { order: Record<string, unknown> | null; row: Row | null } = {
  order: null,
  row: null,
}

/** Just enough of the query builder for this module's calls. */
function table(name: string) {
  if (name === 'orders' || name === 'marketplace_connections') {
    const data =
      name === 'orders' ? state.order : { access_token_encrypted: 'x' }
    const q = {
      select: () => q,
      eq: () => q,
      maybeSingle: async () => ({ data, error: null }),
    }
    return q
  }
  if (name === 'sync_logs') return { insert: async () => ({ error: null }) }
  return {
    insert: async (row: { status: string }) => {
      if (state.row) return { error: { code: '23505' } }
      state.row = {
        text_message_id: null,
        image_message_id: null,
        attempted_at: new Date().toISOString(),
        ...row,
      }
      return { error: null }
    },
    update: (changes: Partial<Row>) => ({
      eq: () => ({
        or: (filter: string) => ({
          select: async () => {
            const staleBefore = filter.split('attempted_at.lt.')[1].slice(0, -1)
            const free =
              state.row?.status === 'failed' ||
              (state.row?.status === 'sending' &&
                state.row.attempted_at < staleBefore)
            if (!free || !state.row) return { data: [], error: null }
            Object.assign(state.row, changes)
            return { data: [{ ...state.row }], error: null }
          },
        }),
        then: (resolve: (v: { error: null }) => void) => {
          Object.assign(state.row!, changes)
          resolve({ error: null })
        },
      }),
    }),
    select: () => ({
      eq: () => ({
        maybeSingle: async () => ({ data: state.row, error: null }),
      }),
    }),
  }
}

vi.mock('#/lib/supabase/admin', () => ({
  getSupabaseAdminClient: () => ({ from: table }),
}))
vi.mock('./sync-engine', () => ({
  ensureFreshConnection: async (c: unknown) => c,
}))
const chat = vi.hoisted(() => ({
  openBuyerConversation: vi.fn(),
  uploadBuyerImage: vi.fn(),
  sendBuyerMessage: vi.fn(),
}))
vi.mock('./tiktok-shop/customer-service', () => chat)
const shopee = vi.hoisted(() => ({
  findBuyerUserId: vi.fn(),
  uploadChatImage: vi.fn(),
  sendChatMessage: vi.fn(),
}))
vi.mock('./shopee/customer-service', () => shopee)

const { sendPackingPhoto } = await import('./packing-photo')

const send = (manual = false) =>
  sendPackingPhoto({
    orderId: 'o1',
    photo: Buffer.from('jpg'),
    contentType: 'image/jpeg',
    manual,
  })
const sentTypes = () =>
  chat.sendBuyerMessage.mock.calls.map((c) => (c[2] as { type: string }).type)

beforeEach(() => {
  vi.clearAllMocks()
  state.row = null
  state.order = {
    id: 'o1',
    source: 'tiktok_shop',
    status: 'paid',
    external_order_id: '58',
  }
  chat.openBuyerConversation.mockResolvedValue('c1')
  chat.uploadBuyerImage.mockResolvedValue({ url: 'u', width: 1, height: 1 })
  chat.sendBuyerMessage.mockResolvedValue('m1')
  vi.stubEnv('TIKTOK_PACKING_PHOTO_MODE', 'live')
  vi.stubEnv('SHOPEE_PACKING_PHOTO_MODE', '')
  shopee.findBuyerUserId.mockResolvedValue(7)
  shopee.uploadChatImage.mockResolvedValue('https://img.test/1')
  shopee.sendChatMessage.mockResolvedValue('s1')
})

describe('sendPackingPhoto', () => {
  it('sends nothing when off or unset, even if staff press Send', async () => {
    for (const mode of ['', 'off', 'on']) {
      vi.stubEnv('TIKTOK_PACKING_PHOTO_MODE', mode)
      expect((await send(true)).status).toBe('held')
    }
    expect(chat.sendBuyerMessage).not.toHaveBeenCalled()
  })

  it('in test mode sends only when staff press Send', async () => {
    vi.stubEnv('TIKTOK_PACKING_PHOTO_MODE', 'test')
    expect((await send()).status).toBe('held')
    expect(chat.sendBuyerMessage).not.toHaveBeenCalled()
    expect((await send(true)).status).toBe('sent')
  })

  it('sends the message then the photo, once per order', async () => {
    expect((await send()).status).toBe('sent')
    expect((await send(true)).status).toBe('already_sent')
    expect(sentTypes()).toEqual(['TEXT', 'IMAGE'])
  })

  it('does not send twice when two stations send together', async () => {
    const results = await Promise.all([send(), send()])
    expect(results.map((r) => r.status).sort()).toEqual(['held', 'sent'])
    expect(sentTypes()).toEqual(['TEXT', 'IMAGE'])
  })

  it('never messages buyers of other channels or cancelled orders', async () => {
    state.order = { ...state.order, source: 'storefront' }
    expect((await send()).status).toBe('held')
    state.order = { ...state.order, source: 'tiktok_shop', status: 'cancelled' }
    expect((await send()).status).toBe('held')
    expect(chat.openBuyerConversation).not.toHaveBeenCalled()
  })

  it('sends no message when the photo upload fails', async () => {
    chat.uploadBuyerImage.mockRejectedValueOnce(new Error('too big'))
    expect(await send()).toEqual({ status: 'failed', reason: 'too big' })
    expect(chat.sendBuyerMessage).not.toHaveBeenCalled()
    expect(state.row?.status).toBe('failed')
  })

  it('a retry does not repeat the message that already went through', async () => {
    chat.sendBuyerMessage
      .mockResolvedValueOnce('m1')
      .mockRejectedValueOnce(new Error('timeout'))
    expect((await send()).status).toBe('failed')
    expect((await send(true)).status).toBe('sent')
    expect(sentTypes()).toEqual(['TEXT', 'IMAGE', 'IMAGE'])
  })
})

describe('Shopee', () => {
  beforeEach(() => {
    state.order = { ...state.order, source: 'shopee' }
  })
  const types = () =>
    shopee.sendChatMessage.mock.calls.map(
      (c) => (c[3] as { message_type: string }).message_type,
    )

  it('has its own switch: TikTok being live sends nothing on Shopee', async () => {
    expect((await send(true)).status).toBe('held')
    expect(shopee.sendChatMessage).not.toHaveBeenCalled()
  })

  it('in test mode sends only when staff press Send', async () => {
    vi.stubEnv('SHOPEE_PACKING_PHOTO_MODE', 'test')
    expect((await send()).status).toBe('held')
    expect((await send(true)).status).toBe('sent')
  })

  it('sends the message then the photo, once, in Shopee chat only', async () => {
    vi.stubEnv('SHOPEE_PACKING_PHOTO_MODE', 'live')
    expect((await send()).status).toBe('sent')
    expect((await send()).status).toBe('already_sent')
    expect(types()).toEqual(['text', 'image'])
    expect(shopee.sendChatMessage.mock.calls.map((c) => c[2])).toEqual([
      '58',
      '58',
    ])
    expect(chat.sendBuyerMessage).not.toHaveBeenCalled()
  })

  it('sends no message when the photo upload fails', async () => {
    vi.stubEnv('SHOPEE_PACKING_PHOTO_MODE', 'live')
    shopee.uploadChatImage.mockRejectedValueOnce(new Error('too big'))
    expect((await send()).status).toBe('failed')
    expect(shopee.sendChatMessage).not.toHaveBeenCalled()
  })
})
