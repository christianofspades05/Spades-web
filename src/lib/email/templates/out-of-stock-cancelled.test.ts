import { expect, it } from 'vitest'
import { outOfStockCancelledEmailHtml } from './out-of-stock-cancelled'

const input = {
  orderNumber: 'SPD-1',
  customerFirstName: 'Ana',
  outOfStockItems: ['Boxy Tee (Black / L)'],
  isPaid: false,
  shopUrl: 'https://www.spades-official.com/',
}

it('names the item, and only mentions a refund when money was received', () => {
  const unpaid = outOfStockCancelledEmailHtml(input)
  expect(unpaid).toContain('Boxy Tee (Black / L)')
  expect(unpaid).toContain("haven't been charged")
  expect(unpaid).not.toContain('refund')

  const paid = outOfStockCancelledEmailHtml({ ...input, isPaid: true })
  expect(paid).toContain('refund')
  expect(paid).not.toContain("haven't been charged")
})

it('still reads properly when the item is not known', () => {
  const html = outOfStockCancelledEmailHtml({ ...input, outOfStockItems: [] })
  expect(html).toContain('an item in it ran out of stock')
  expect(html).not.toContain('<ul')
})

it('escapes names', () => {
  const html = outOfStockCancelledEmailHtml({
    ...input,
    customerFirstName: '<b>x',
    outOfStockItems: ['<i>y'],
  })
  expect(html).not.toContain('<b>')
  expect(html).not.toContain('<i>')
})
