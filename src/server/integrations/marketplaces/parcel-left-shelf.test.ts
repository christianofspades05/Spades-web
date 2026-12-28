import { describe, expect, it, vi } from 'vitest'

vi.mock('#/lib/supabase/admin', () => ({ getSupabaseAdminClient: vi.fn() }))

const { parcelLeftShelf } = await import('./sync-engine')

describe('parcelLeftShelf', () => {
  it('holds restock once the order is packed or shipped', () => {
    expect(parcelLeftShelf('packed', [])).toBe(true)
    expect(parcelLeftShelf('shipped', [])).toBe(true)
    expect(parcelLeftShelf('delivered', [])).toBe(true)
  })

  it('holds restock when the shipment is packed or with the courier', () => {
    expect(
      parcelLeftShelf('paid', [{ status: 'packed', shipped_at: null }]),
    ).toBe(true)
    expect(
      parcelLeftShelf('paid', [{ status: 'in_transit', shipped_at: null }]),
    ).toBe(true)
    expect(
      parcelLeftShelf('paid', [
        { status: 'pending', shipped_at: '2026-12-20T00:00:00Z' },
      ]),
    ).toBe(true)
  })

  it('restocks right away when nothing was packed yet', () => {
    expect(parcelLeftShelf('paid', [])).toBe(false)
    expect(parcelLeftShelf('processing', [])).toBe(false)
    expect(
      parcelLeftShelf('paid', [{ status: 'pending', shipped_at: null }]),
    ).toBe(false)
  })
})
