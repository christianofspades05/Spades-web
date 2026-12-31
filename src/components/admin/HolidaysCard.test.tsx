// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { HolidaysCard } from './HolidaysCard'

const staff = vi.hoisted(() => ({
  saveDayMark: vi.fn(() => Promise.resolve()),
  deleteDayMark: vi.fn(() => Promise.resolve()),
  setHolidayPay: vi.fn(() => Promise.resolve()),
}))
vi.mock('#/server/admin/payroll', () => staff)
vi.mock('@tanstack/react-router', () => ({
  useRouter: () => ({ invalidate: () => Promise.resolve() }),
}))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

const rizal = {
  id: 'h1',
  employee_id: null,
  mark_date: '2026-12-30',
  note: 'Rizal Day',
  paid_hours: 8,
  premium_percent: 100,
  locked: false,
}
const dates = { from: '2026-12-16', to: '2026-12-31' }

it('changes only the LIVE holidays from the LIVE seller payroll', () => {
  vi.spyOn(window, 'confirm').mockReturnValue(true)
  const onSave = vi.fn(() => Promise.resolve())
  const onRemove = vi.fn(() => Promise.resolve())
  render(
    <HolidaysCard
      {...dates}
      liveSellers
      holidays={[rizal]}
      employees={[]}
      onSave={onSave}
      onRemove={onRemove}
    />,
  )
  fireEvent.click(screen.getByText('Remove'))
  expect(onRemove).toHaveBeenCalledWith('h1')

  cleanup()
  render(
    <HolidaysCard
      {...dates}
      liveSellers
      holidays={[rizal]}
      employees={[]}
      onSave={onSave}
      onRemove={onRemove}
    />,
  )
  fireEvent.click(screen.getByText('Edit'))
  fireEvent.click(screen.getByLabelText(/even with no LIVE/))
  fireEvent.click(screen.getByText('Save holiday'))
  expect(onSave).toHaveBeenCalledWith(
    expect.objectContaining({ id: 'h1', paidHours: 0, premiumPercent: 100 }),
  )
  expect(staff.saveDayMark).not.toHaveBeenCalled()
  expect(staff.deleteDayMark).not.toHaveBeenCalled()
})

it('saves staff holidays to the staff payroll', () => {
  render(<HolidaysCard {...dates} holidays={[rizal]} employees={[]} />)
  fireEvent.click(screen.getByText('Edit'))
  fireEvent.click(screen.getByText('Save holiday'))
  expect(staff.saveDayMark).toHaveBeenCalledWith({
    data: expect.objectContaining({ kind: 'holiday', paidHours: 8 }),
  })
})
