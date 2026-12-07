/**
 * Visitor country/city from request headers.
 *
 * Normally Vercel's own `x-vercel-ip-country` / `x-vercel-ip-city`. But a
 * domain proxied through Cloudflare (orange cloud — ysraelbrand.com, as of
 * Dec 2026) reaches Vercel from a Cloudflare server, so those headers
 * describe Cloudflare's edge (usually Singapore or the US), not the
 * visitor. Cloudflare passes the real visitor country as `cf-ipcountry`,
 * so use that when the request came through Cloudflare. It sends no city
 * on our plan, and Vercel's city would be the edge's, so city is null then.
 */
export interface VisitorGeo {
  country: string | null
  city: string | null
}

export function visitorGeoFromHeaders(
  get: (name: string) => string | null | undefined,
): VisitorGeo {
  const cfCountry = get('cf-ipcountry')?.trim().toUpperCase()
  const viaCloudflare = Boolean(get('cf-ray')) || Boolean(cfCountry)
  if (viaCloudflare) {
    // XX = unknown, T1 = Tor exit node.
    const valid =
      cfCountry &&
      /^[A-Z]{2}$/.test(cfCountry) &&
      cfCountry !== 'XX' &&
      cfCountry !== 'T1'
    return { country: valid ? cfCountry : null, city: null }
  }

  const country = get('x-vercel-ip-country')?.trim().toUpperCase() || null
  const rawCity = get('x-vercel-ip-city')
  let city: string | null = null
  if (rawCity) {
    try {
      city = decodeURIComponent(rawCity)
    } catch {
      city = rawCity
    }
  }
  return { country, city }
}
