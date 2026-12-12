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
  it('records nothing now that everyone sees sizes', () => {
    const cookie = 'foo=1; ab_cs=B; bar=2'
    expect(readCookie(cookie, 'ab_cs')).toBe('B')
    expect(
      recordedAbVariant(cookie, { killed: false, nowMs: AFTER }),
    ).toBeNull()
    expect(recordedAbVariant(cookie, { killed: true, nowMs: AFTER })).toBeNull()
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

  it('shows sizes (B) to everyone and sets no group cookie', () => {
    for (let i = 0; i < 20; i++) {
      clearCookies()
      expect(runBoot(false, AFTER)).toBe('B')
    }
    expect(readCookie(document.cookie, 'ab_cs')).toBeNull()
  })

  it('shows sizes to old A-group visitors too', () => {
    document.cookie = 'ab_cs=A; path=/'
    expect(runBoot(false, AFTER)).toBe('B')
  })

  it('kill switch shows A even to B visitors', () => {
    document.cookie = 'ab_cs=B; path=/'
    expect(runBoot(true, AFTER)).toBe('A')
  })

  it('restores the saved My size, but not while killed', () => {
    localStorage.setItem('spades_my_size', 'L')
    runBoot(false, AFTER)
    expect(document.documentElement.getAttribute('data-my-size')).toBe('L')

    document.documentElement.removeAttribute('data-my-size')
    runBoot(true, AFTER)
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
