// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import {
  CARD_SIZES_LAUNCH_MS,
  buildCardSizesBootScript,
  readCookie,
  recordedAbVariant,
} from './card-sizes'

const AFTER = CARD_SIZES_LAUNCH_MS + 1000
const BEFORE = CARD_SIZES_LAUNCH_MS - 1000

describe('recordedAbVariant', () => {
  it('records the cookie group only while the test runs', () => {
    const cookie = 'foo=1; ab_cs=B; bar=2'
    expect(readCookie(cookie, 'ab_cs')).toBe('B')
    expect(recordedAbVariant(cookie, { killed: false, nowMs: AFTER })).toBe('B')
    expect(recordedAbVariant(cookie, { killed: true, nowMs: AFTER })).toBeNull()
    expect(
      recordedAbVariant(cookie, { killed: false, nowMs: BEFORE }),
    ).toBeNull()
    expect(
      recordedAbVariant('ab_cs=C', { killed: false, nowMs: AFTER }),
    ).toBeNull()
  })
})

function runBoot(killed: boolean, now: number) {
  const realNow = Date.now
  Date.now = () => now
  try {
    new Function(buildCardSizesBootScript(killed))()
  } finally {
    Date.now = realNow
  }
  return document.documentElement.getAttribute('data-ab-cs')
}

function clearCookies() {
  for (const c of document.cookie.split('; ')) {
    const name = c.split('=')[0]
    if (name) document.cookie = `${name}=; path=/; max-age=0`
  }
}

describe('buildCardSizesBootScript', () => {
  beforeEach(() => {
    clearCookies()
    localStorage.clear()
    document.documentElement.removeAttribute('data-ab-cs')
    document.documentElement.removeAttribute('data-my-size')
  })

  it('shows A to everyone before launch and assigns nobody', () => {
    expect(runBoot(false, BEFORE)).toBe('A')
    expect(readCookie(document.cookie, 'ab_cs')).toBeNull()
  })

  it('assigns a sticky group after launch', () => {
    const first = runBoot(false, AFTER)
    expect(['A', 'B']).toContain(first)
    expect(readCookie(document.cookie, 'ab_cs')).toBe(first)
    for (let i = 0; i < 5; i++) expect(runBoot(false, AFTER)).toBe(first)
  })

  it('splits roughly 50/50', () => {
    let b = 0
    for (let i = 0; i < 2000; i++) {
      clearCookies()
      if (runBoot(false, AFTER) === 'B') b++
    }
    expect(b).toBeGreaterThan(850)
    expect(b).toBeLessThan(1150)
  })

  it('kill switch shows A even to B visitors', () => {
    document.cookie = 'ab_cs=B; path=/'
    expect(runBoot(true, AFTER)).toBe('A')
  })

  it('restores the saved My size for B only', () => {
    localStorage.setItem('spades_my_size', 'L')
    document.cookie = 'ab_cs=B; path=/'
    runBoot(false, AFTER)
    expect(document.documentElement.getAttribute('data-my-size')).toBe('L')

    document.documentElement.removeAttribute('data-my-size')
    document.cookie = 'ab_cs=A; path=/'
    runBoot(false, AFTER)
    expect(document.documentElement.getAttribute('data-my-size')).toBeNull()
  })

  it('kill switch also overrides the staff preview', () => {
    document.cookie = 'ff_preview=all; path=/'
    expect(runBoot(true, AFTER)).toBe('A')
  })

  it('staff preview forces B before launch', () => {
    document.cookie = 'ff_preview=card_sizes; path=/'
    expect(runBoot(false, BEFORE)).toBe('B')
  })
})
