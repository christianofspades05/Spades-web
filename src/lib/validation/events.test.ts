import { describe, expect, it } from 'vitest'
import { eventInputSchema } from './events'

const base = {
  name: 'Holiday drop',
  startsAt: '2026-12-01T02:00:00.000Z',
  endsAt: '2026-12-10T12:00:00.000Z',
}

describe('eventInputSchema', () => {
  it('defaults to a regular event and still requires place and slots', () => {
    const result = eventInputSchema.safeParse(base)
    expect(result.success).toBe(false)
    const paths = result.error?.issues.map((i) => i.path.join('.'))
    expect(paths).toContain('locationName')
    expect(paths).toContain('totalSlots')
  })

  it('accepts a regular event with place and slots', () => {
    const result = eventInputSchema.safeParse({
      ...base,
      locationName: 'Spades Flagship Store, Makati',
      totalSlots: 20,
      feePesos: 0,
    })
    expect(result.success).toBe(true)
    expect(result.data?.eventType).toBe('regular')
  })

  it('accepts a giveaway without place, slots or fee', () => {
    const result = eventInputSchema.safeParse({
      ...base,
      eventType: 'giveaway',
      prizeWorthPesos: 5000,
      winnerCount: 3,
      instagramPostUrl: 'https://www.instagram.com/p/abc123/',
      joinSteps: [
        'Like and share this post',
        'Follow the steps in the comments',
      ],
    })
    expect(result.success).toBe(true)
  })

  it('requires the giveaway fields', () => {
    const result = eventInputSchema.safeParse({
      ...base,
      eventType: 'giveaway',
    })
    expect(result.success).toBe(false)
    const paths = result.error?.issues.map((i) => i.path.join('.'))
    expect(paths).toEqual(
      expect.arrayContaining([
        'prizeWorthPesos',
        'winnerCount',
        'instagramPostUrl',
        'joinSteps',
      ]),
    )
  })

  it('rejects a draw date before entries open', () => {
    const result = eventInputSchema.safeParse({
      ...base,
      endsAt: '2026-11-30T00:00:00.000Z',
      eventType: 'giveaway',
      prizeWorthPesos: 5000,
      winnerCount: 1,
      instagramPostUrl: 'https://www.instagram.com/p/abc123/',
      joinSteps: ['Like this post'],
    })
    expect(result.success).toBe(false)
    expect(result.error?.issues[0]?.message).toMatch(/draw date/)
  })
})
