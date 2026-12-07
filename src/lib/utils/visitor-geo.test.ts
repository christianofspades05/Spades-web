import { describe, expect, it } from 'vitest'
import { visitorGeoFromHeaders } from './visitor-geo'

const headers = (h: Record<string, string>) => (name: string) => h[name]

describe('visitorGeoFromHeaders', () => {
  it('uses Vercel headers for a direct request', () => {
    expect(
      visitorGeoFromHeaders(
        headers({
          'x-vercel-ip-country': 'PH',
          'x-vercel-ip-city': 'Quezon%20City',
        }),
      ),
    ).toEqual({ country: 'PH', city: 'Quezon City' })
  })

  it("prefers Cloudflare's country and drops the edge city when proxied", () => {
    expect(
      visitorGeoFromHeaders(
        headers({
          'cf-ray': 'abc-SIN',
          'cf-ipcountry': 'PH',
          'x-vercel-ip-country': 'SG',
          'x-vercel-ip-city': 'Singapore',
        }),
      ),
    ).toEqual({ country: 'PH', city: null })
  })

  it('returns no country for unknown or Tor via Cloudflare', () => {
    for (const code of ['XX', 'T1']) {
      expect(
        visitorGeoFromHeaders(
          headers({
            'cf-ray': 'x',
            'cf-ipcountry': code,
            'x-vercel-ip-country': 'US',
          }),
        ).country,
      ).toBeNull()
    }
  })

  it('returns nulls with no headers (local dev)', () => {
    expect(visitorGeoFromHeaders(headers({}))).toEqual({
      country: null,
      city: null,
    })
  })
})
