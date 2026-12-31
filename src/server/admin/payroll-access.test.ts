import { expect, it, vi } from 'vitest'
import { requireLivePayrollViewer, requirePayrollOwner } from './payroll-access'

const staff = vi.hoisted(() => ({ current: {} }))
vi.mock('#/lib/auth/guards', () => ({
  requireStaff: () => Promise.resolve(staff.current),
  ForbiddenError: class extends Error {},
}))

it('a LIVE pay viewer sees LIVE pay but not staff payroll', async () => {
  staff.current = { can_manage_payroll: false, can_view_live_payroll: true }
  await expect(requireLivePayrollViewer()).resolves.toBe(staff.current)
  await expect(requirePayrollOwner()).rejects.toThrow('owner')
})

it('the owner sees both, other staff neither', async () => {
  staff.current = { can_manage_payroll: true, can_view_live_payroll: false }
  await expect(requireLivePayrollViewer()).resolves.toBe(staff.current)
  await expect(requirePayrollOwner()).resolves.toBe(staff.current)

  staff.current = { can_manage_payroll: false, can_view_live_payroll: false }
  await expect(requireLivePayrollViewer()).rejects.toThrow('owner')
  await expect(requirePayrollOwner()).rejects.toThrow('owner')
})
