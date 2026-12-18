/**
 * Pure helpers for the admin Missing Items feature (client-safe).
 */

/** shipments.carrier is free text from staff and marketplace imports
 *  ("J&T", "J&T Express", "jnt", "SPX Express", ...). Group the spellings
 *  so the by-courier breakdown isn't split across variants. */
export function normalizeCarrier(
  carrier: string | null | undefined,
  shippingMethod?: string | null,
): string {
  const raw = (carrier ?? '').trim()
  const key = raw.toLowerCase().replace(/[^a-z0-9]/g, '')
  if (!key) return shippingMethod === 'lalamove' ? 'Lalamove' : 'Unknown'
  if (key.startsWith('jt') || key.startsWith('jnt')) return 'J&T'
  if (key.startsWith('spx') || key.startsWith('shopeexpress')) return 'SPX'
  if (key.startsWith('lalamove')) return 'Lalamove'
  if (key.startsWith('dhl')) return 'DHL'
  return raw
}

/** "Missing: 1 · Reported" / "Missing: 2 · Not reported yet". */
export function missingItemLabel(
  quantityMissing: number,
  reported: boolean,
): string {
  return `Missing: ${quantityMissing} · ${reported ? 'Reported' : 'Not reported yet'}`
}

/** Units of a line to put back in stock on cancel: never the missing
 *  ones (they aren't physically here). */
export function restockableQuantity(
  quantity: number,
  quantityMissing: number | undefined,
): number {
  return Math.max(0, quantity - (quantityMissing ?? 0))
}
