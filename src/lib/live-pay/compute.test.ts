import { expect, it } from 'vitest'
import {
  addDayOffHolidays,
  applyPaid,
  buildSlots,
  lateDeductionMinutes,
  salesBonusCents,
  usualSeller,
} from './compute'
import type { PayLive, SessionSeller, SlotOverride } from './compute'

const live = (
  start: string,
  end: string | null,
  pesos: number | null = 0,
  id = start,
): PayLive => ({
  id,
  startedAt: `2026-12-${start}:00+08:00`,
  endedAt: end && `2026-12-${end}:00+08:00`,
  realCents: pesos === null ? null : pesos * 100,
})
const cosmo: SessionSeller[] = [
  { session: 'morning', effectiveFrom: '2026-12-01', sellerId: 'cosmo' },
]
const slot = (l: PayLive[], o: SlotOverride[] = []) =>
  buildSlots(l, cosmo, o)[0]

it('before Dec 16, 10 minutes late is full pay and 11 loses an hour', () => {
  expect(slot([live('10T10:05', '10T14:00')])).toMatchObject({
    sellerId: 'cosmo',
    hours: 4,
    payCents: 70_000,
  })
  expect(slot([live('10T10:10', '10T14:00')]).payCents).toBe(70_000)
  expect(slot([live('10T10:11', '10T14:00')])).toMatchObject({
    lateMinutes: 11,
    hours: 3,
    payCents: 52_500,
  })
  expect(
    [0, 10, 11, 70, 71].map((m) => lateDeductionMinutes(m, '2026-12-15')),
  ).toEqual([0, 0, 60, 60, 120])
})

it('from Dec 16, up to 10 minutes late loses those minutes', () => {
  expect(
    [0, 1, 10, 11, 60, 68, 70, 71, 93].map((m) =>
      lateDeductionMinutes(m, '2026-12-16'),
    ),
  ).toEqual([0, 1, 10, 60, 60, 68, 70, 120, 120])
  const pay = (start: string) =>
    buildSlots([live(start, '17T09:00')], [], [])[0].payCents
  expect(pay('17T05:00')).toBe(70_000)
  // 3 h 50 m at ₱175.
  expect(pay('17T05:10')).toBe(67_083)
  expect(pay('17T05:11')).toBe(52_500)
  // 2 h 52 m at ₱175.
  expect(pay('17T06:08')).toBe(50_167)
})

it('before Dec 16, adds 300 at 20k and 800 at 30k of real sales', () => {
  expect(
    [19_999.99, 20_000, 29_999, 30_000].map((p) =>
      salesBonusCents(p * 100, '2026-12-15'),
    ),
  ).toEqual([0, 30_000, 30_000, 80_000])
  expect(slot([live('10T10:00', '10T14:00', 30_000)]).payCents).toBe(150_000)
})

it('from Dec 16, adds 300 at 30k and 800 at 40k of real sales', () => {
  expect(
    [20_000, 29_999.99, 30_000, 39_999, 40_000].map((p) =>
      salesBonusCents(p * 100, '2026-12-16'),
    ),
  ).toEqual([0, 0, 30_000, 30_000, 80_000])
})

it('pays a restarted LIVE once and adds its sales together', () => {
  const slots = buildSlots(
    [
      live('22T08:14', '22T09:02', 18_000),
      live('22T05:00', '22T08:12', 12_000),
    ],
    [],
    [],
  )
  expect(slots).toHaveLength(1)
  expect(slots[0]).toMatchObject({
    hours: 4,
    lateMinutes: 0,
    bonusCents: 30_000,
    flags: [],
  })
})

it('restarts after midnight stay with last night', () => {
  const slots = buildSlots(
    [live('23T22:00', '24T00:56'), live('24T00:57', '24T02:00')],
    [],
    [],
  )
  expect(slots.map((s) => [s.key, s.hours])).toEqual([['2026-12-23:late', 4]])
})

it('pays the shorter afternoon schedules for their own hours', () => {
  expect(slot([live('10T15:00', '10T18:01')]).hours).toBe(3)
  expect(slot([live('10T14:03', '10T17:03')]).hours).toBe(3)
  expect(slot([live('10T14:00', '10T18:00')]).hours).toBe(4)
  expect(slot([live('10T15:00', '10T17:00')]).hours).toBe(2)
})

it('a custom LIVE has no usual seller and is paid by length', () => {
  expect(slot([live('29T20:00', '30T02:00', 0, '7')])).toMatchObject({
    key: '2026-12-29:custom-7',
    label: '8 PM – 2 AM',
    sellerId: null,
    hours: 6,
    payCents: 105_000,
  })
})

it('flags LIVEs that ended early and does not pay false starts', () => {
  expect(slot([live('10T10:00', '10T12:00')])).toMatchObject({
    hours: 4,
    flags: ['ended_early'],
  })
  const short = slot([live('15T05:00', '15T05:02')])
  expect(short.payCents).toBe(0)
  expect(short.flags).toContain('short')
})

it('uses the seller and hours set for that day over the usual ones', () => {
  const key = '2026-12-10:morning'
  const l = [live('10T10:00', '10T14:00')]
  const set = (o: Partial<SlotOverride>) =>
    slot(l, [
      { slotKey: key, sellerSet: false, sellerId: null, hours: null, ...o },
    ])
  expect(set({ sellerSet: true, sellerId: 'ana' }).sellerId).toBe('ana')
  expect(set({ sellerSet: true }).sellerId).toBeNull()
  expect(set({ hours: 2.5 })).toMatchObject({
    sellerId: 'cosmo',
    payCents: 43_750,
    hoursEdited: true,
  })
})

it('a new usual seller only applies from their start date', () => {
  const sellers = [
    ...cosmo,
    { session: 'morning', effectiveFrom: '2026-12-16', sellerId: 'ana' },
  ]
  expect(usualSeller(sellers, 'morning', '2026-12-15')).toBe('cosmo')
  expect(usualSeller(sellers, 'morning', '2026-12-16')).toBe('ana')
  expect(usualSeller(sellers, 'morning', '2026-11-30')).toBeNull()
})

it('paid slots never change or move to another seller', () => {
  const l = (pesos: number) => [live('10T10:00', '10T14:00', pesos)]
  const paid = buildSlots(l(30_000), cosmo, [])
  const now = buildSlots(l(10_000), [{ ...cosmo[0], sellerId: 'ana' }], [])
  expect(applyPaid(now, paid)).toMatchObject([
    { sellerId: 'cosmo', payCents: 150_000 },
  ])
})

it('a holiday raises hourly pay but not the bonus', () => {
  const l = [live('10T10:00', '10T14:00', 20_000)]
  const holidays = [
    {
      date: '2026-12-10',
      name: 'Rizal Day',
      premiumPercent: 100,
      paidIfOff: true,
    },
  ]
  const pay = (excludedSellerIds: string[]) =>
    buildSlots(l, cosmo, [], { holidays, excludedSellerIds })[0]
  expect(pay([])).toMatchObject({
    holiday: { name: 'Rizal Day', premiumPercent: 100 },
    hourlyCents: 70_000,
    holidayCents: 70_000,
    bonusCents: 30_000,
    payCents: 170_000,
  })
  expect(pay(['cosmo'])).toMatchObject({ holiday: null, payCents: 100_000 })
})

it('a session past midnight goes by the day it started', () => {
  const rules = (date: string) => ({
    holidays: [{ date, name: 'Holiday', premiumPercent: 30, paidIfOff: false }],
    excludedSellerIds: [],
  })
  const l = [live('24T22:00', '25T02:00')]
  expect(buildSlots(l, [], [], rules('2026-12-24'))[0].payCents).toBe(91_000)
  expect(buildSlots(l, [], [], rules('2026-12-25'))[0].payCents).toBe(70_000)
})

it('real sales are final 3 days after the last LIVE ended', () => {
  expect(
    slot([live('10T10:00', '10T11:00'), live('10T11:05', '10T14:00')])
      .salesFinalAt,
  ).toBe('2026-12-13T06:00:00.000Z')
})

it('pays 700 for a regular holiday with no LIVE, or the higher of the two', () => {
  const rizal = {
    date: '2026-12-30',
    name: 'Rizal Day',
    premiumPercent: 100,
    paidIfOff: true,
  }
  const usual = ['cosmo', 'la', 'sabian'].map((sellerId, i) => ({
    session: ['early', 'evening', 'afternoon'][i],
    effectiveFrom: '2026-12-16',
    sellerId,
  }))
  const pay = (lives: PayLive[], h = rizal, today = '2026-12-31') =>
    addDayOffHolidays(
      buildSlots(lives, usual, [], { holidays: [h], excludedSellerIds: [] }),
      usual,
      // Sabian is unticked; ana has no usual session.
      ['cosmo', 'la', 'ana'],
      [h],
      today,
    ).map((s) => [s.session, s.sellerId, s.payCents])

  expect(pay([live('30T05:00', '30T09:00')])).toEqual([
    ['holiday', 'la', 70_000],
    ['early', 'cosmo', 140_000],
  ])
  // 3 h late leaves 1 paid hour, doubled to 350, so 350 more.
  expect(pay([live('30T07:11', '30T09:00')])).toEqual([
    ['holiday', 'cosmo', 35_000],
    ['holiday', 'la', 70_000],
    ['early', 'cosmo', 35_000],
  ])
  expect(pay([], { ...rizal, paidIfOff: false })).toEqual([])
  // Today's LIVEs aren't in yet.
  expect(pay([], rizal, '2026-12-30')).toEqual([])
  expect(pay([], { ...rizal, date: '2026-12-10' })).toEqual([])
})

it('a paid day off is not added twice', () => {
  const h = [
    { date: '2026-12-10', name: 'H', premiumPercent: 100, paidIfOff: true },
  ]
  const once = addDayOffHolidays([], cosmo, ['cosmo'], h, '2026-12-31')
  expect(once).toHaveLength(1)
  expect(addDayOffHolidays(once, cosmo, ['cosmo'], h, '2026-12-31')).toEqual(
    once,
  )
})
