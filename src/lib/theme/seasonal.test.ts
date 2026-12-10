// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  GIFT_ORDER_NOTE,
  applySeasonalAttributes,
  buildSeasonalBootScript,
  formatCutoffLabel,
  isNoPalettePath,
  resolveActiveTheme,
  splitOnDatePlaceholder,
  withGiftNote,
} from './seasonal'
import type { SeasonalThemeConfig } from './seasonal'

// Dec 13, 2026 00:00 Manila → Dec 26, 2026 23:59:59 Manila; cutoff Dec 18
// 23:59:59 Manila (the seeded defaults in migration 0153).
const START = Date.parse('2026-12-13T00:00:00+08:00')
const END = Date.parse('2026-12-26T23:59:59+08:00')
const CUTOFF = Date.parse('2026-12-18T23:59:59+08:00')

function config(
  overrides: Partial<SeasonalThemeConfig> = {},
): SeasonalThemeConfig {
  return {
    mode: 'scheduled',
    startMs: START,
    endMs: END,
    cutoffMs: CUTOFF,
    announcementEnabled: true,
    announcementText: 'Order by {date} for delivery before Christmas',
    announcementAfterText: 'Orders after {date} may arrive after Christmas.',
    snowEnabled: false,
    giftSectionTitle: 'Christmas picks',
    giftCollectionSlug: null,
    ...overrides,
  }
}

describe('resolveActiveTheme', () => {
  it('follows the schedule, inclusive at both ends', () => {
    expect(resolveActiveTheme(config(), START - 1)).toBe('default')
    expect(resolveActiveTheme(config(), START)).toBe('christmas')
    expect(resolveActiveTheme(config(), END)).toBe('christmas')
    expect(resolveActiveTheme(config(), END + 1)).toBe('default')
  })

  it('manual modes ignore the schedule', () => {
    expect(resolveActiveTheme(config({ mode: 'christmas' }), END + 1e9)).toBe(
      'christmas',
    )
    expect(resolveActiveTheme(config({ mode: 'default' }), START + 1)).toBe(
      'default',
    )
  })

  it('a schedule missing a date, or no settings at all, is default', () => {
    expect(resolveActiveTheme(config({ endMs: null }), START + 1)).toBe(
      'default',
    )
    expect(resolveActiveTheme(null, START + 1)).toBe('default')
  })
})

describe('display helpers', () => {
  it('formats the cutoff in Manila time', () => {
    expect(formatCutoffLabel(CUTOFF)).toBe('Dec 18')
    // 23:30 UTC on Dec 17 is already Dec 18 in Manila.
    expect(formatCutoffLabel(Date.parse('2026-12-17T23:30:00Z'))).toBe('Dec 18')
  })

  it('splits around {date}', () => {
    expect(splitOnDatePlaceholder('Order by {date} now')).toEqual([
      'Order by ',
      ' now',
    ])
    expect(splitOnDatePlaceholder('No date')).toEqual(['No date'])
  })

  it('checkout keeps the default colors', () => {
    expect(isNoPalettePath('/checkout')).toBe(true)
    expect(isNoPalettePath('/checkout/success')).toBe(true)
    expect(isNoPalettePath('/checkouts')).toBe(false)
    expect(isNoPalettePath('/')).toBe(false)
  })
})

describe('withGiftNote', () => {
  it('leaves notes alone when not a gift', () => {
    expect(withGiftNote('Gate code 12', false)).toBe('Gate code 12')
    expect(withGiftNote(undefined, false)).toBeUndefined()
  })

  it('puts the gift line first and keeps the customer note', () => {
    expect(withGiftNote(undefined, true)).toBe(GIFT_ORDER_NOTE)
    expect(withGiftNote('  ', true)).toBe(GIFT_ORDER_NOTE)
    expect(withGiftNote('Gate code 12', true)).toBe(
      `${GIFT_ORDER_NOTE}\nGate code 12`,
    )
  })

  it('never exceeds the notes limit', () => {
    expect(withGiftNote('x'.repeat(500), true)!.length).toBe(500)
  })
})

/** Runs the inline head script as the browser would. */
function runBootScript(cfg: SeasonalThemeConfig | null) {
  new Function(buildSeasonalBootScript(cfg))()
}

function htmlState() {
  const d = document.documentElement
  return {
    season: d.getAttribute('data-season'),
    cutoff: d.getAttribute('data-xmas-cutoff'),
    noPalette: d.hasAttribute('data-no-palette'),
    dark: d.classList.contains('dark'),
    theme: window.__seasonTheme,
  }
}

function reset(url = '/') {
  const d = document.documentElement
  d.removeAttribute('data-season')
  d.removeAttribute('data-xmas-cutoff')
  d.removeAttribute('data-no-palette')
  d.classList.remove('dark')
  window.__seasonTheme = undefined
  sessionStorage.clear()
  window.history.replaceState(null, '', url)
}

describe('boot script and applySeasonalAttributes agree', () => {
  afterEach(() => {
    vi.useRealTimers()
    reset()
  })

  const cases: {
    name: string
    now: number
    url: string
    cfg: SeasonalThemeConfig | null
  }[] = [
    { name: 'before start', now: START - 1000, url: '/', cfg: config() },
    { name: 'in season', now: START + 1000, url: '/', cfg: config() },
    { name: 'after cutoff', now: CUTOFF + 1000, url: '/', cfg: config() },
    { name: 'after end', now: END + 1000, url: '/', cfg: config() },
    { name: 'checkout', now: START + 1000, url: '/checkout', cfg: config() },
    { name: 'no settings', now: START + 1000, url: '/', cfg: null },
    {
      name: 'manual christmas',
      now: END + 1e9,
      url: '/',
      cfg: config({ mode: 'christmas' }),
    },
    {
      name: 'preview christmas',
      now: START - 1e9,
      url: '/?theme_preview=christmas',
      cfg: config(),
    },
    {
      name: 'preview default',
      now: START + 1000,
      url: '/?theme_preview=default',
      cfg: config(),
    },
  ]

  for (const c of cases) {
    it(c.name, () => {
      vi.useFakeTimers({ now: c.now, toFake: ['Date'] })
      reset(c.url)
      runBootScript(c.cfg)
      const fromScript = htmlState()

      reset(c.url)
      applySeasonalAttributes(c.cfg, { enabled: true, nowMs: c.now })
      expect(htmlState()).toEqual(fromScript)
    })
  }

  it('sets the expected attributes in season, after the cutoff', () => {
    vi.useFakeTimers({ now: CUTOFF + 1000, toFake: ['Date'] })
    reset('/')
    runBootScript(config())
    expect(htmlState()).toEqual({
      season: 'christmas',
      cutoff: 'passed',
      noPalette: false,
      dark: true,
      theme: 'christmas',
    })
  })

  it('in season even light-mode visitors get the dark Christmas look', () => {
    vi.useFakeTimers({ now: START + 1000, toFake: ['Date'] })
    reset('/')
    runBootScript(config())
    expect(htmlState().dark).toBe(true)
    reset('/')
    applySeasonalAttributes(config(), { enabled: true, nowMs: START + 1000 })
    expect(htmlState().dark).toBe(true)
  })

  it("out of season the visitor's own light/dark choice is left alone", () => {
    vi.useFakeTimers({ now: END + 1000, toFake: ['Date'] })
    reset('/')
    runBootScript(config())
    applySeasonalAttributes(config(), { enabled: true, nowMs: END + 1000 })
    expect(htmlState().dark).toBe(false)
  })

  it('preview persists for the tab and ?theme_preview=off clears it', () => {
    reset('/?theme_preview=christmas')
    applySeasonalAttributes(config(), { enabled: true, nowMs: START - 1e9 })
    window.history.replaceState(null, '', '/products')
    applySeasonalAttributes(config(), { enabled: true, nowMs: START - 1e9 })
    expect(htmlState().season).toBe('christmas')
    window.history.replaceState(null, '', '/?theme_preview=off')
    applySeasonalAttributes(config(), { enabled: true, nowMs: START - 1e9 })
    expect(htmlState().season).toBeNull()
  })

  it('admin / creator pages never get the theme', () => {
    reset('/admin')
    applySeasonalAttributes(config({ mode: 'christmas' }), { enabled: false })
    expect(htmlState().season).toBeNull()
  })
})
