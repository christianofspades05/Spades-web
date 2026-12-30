import { useState } from 'react'
import { useRouter } from '@tanstack/react-router'
import { getErrorMessage } from '#/lib/utils/errors'
import { assignLiveSeller } from '#/server/admin/live-payroll'
import type { LiveSeller } from '#/server/admin/live-slots'

/** Active sellers, plus the chosen one if they have since left. */
export function SellerOptions({
  sellers,
  sellerId,
}: {
  sellers: LiveSeller[]
  sellerId: string | null
}) {
  return sellers
    .filter((s) => s.isActive || s.id === sellerId)
    .map((s) => (
      <option key={s.id} value={s.id}>
        {s.name}
      </option>
    ))
}

/** Who did a LIVE. Applies to the whole session when it was split in two. */
export function LiveSellerSelect({
  slotKey,
  sellerId,
  sellers,
  disabled = false,
}: {
  slotKey: string
  sellerId: string | null
  sellers: LiveSeller[]
  disabled?: boolean
}) {
  const router = useRouter()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  if (disabled) {
    return (
      <span className="whitespace-nowrap">
        {sellers.find((s) => s.id === sellerId)?.name ?? '—'}
      </span>
    )
  }

  async function handleChange(value: string) {
    setSaving(true)
    setError(null)
    try {
      await assignLiveSeller({ data: { slotKey, sellerId: value || null } })
      await router.invalidate()
    } catch (err) {
      setError(getErrorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <select
        aria-label="Seller"
        value={sellerId ?? ''}
        disabled={saving}
        onChange={(e) => handleChange(e.target.value)}
        className={`rounded-md border bg-white px-2 py-1 text-sm disabled:opacity-50 ${
          sellerId ? 'border-neutral-300' : 'border-amber-400 text-amber-700'
        }`}
      >
        <option value="">Choose seller</option>
        <SellerOptions sellers={sellers} sellerId={sellerId} />
      </select>
      {error && <p className="mt-1 text-xs text-red-600">{error}</p>}
    </>
  )
}
