import { describe, expect, it } from 'vitest'
import { renderFitUploadPromo } from './fit-upload-promo'

describe('renderFitUploadPromo', () => {
  it('links each product with the upload form open and states the reward', () => {
    const html = renderFitUploadPromo(
      [{ name: 'Boxy <Tee>', slug: 'boxy-tee' }],
      { enabled: true, amountCents: 5000 },
      'https://www.spades-official.com',
    )
    expect(html).toContain(
      'https://www.spades-official.com/products/boxy-tee?upload=1',
    )
    expect(html).toContain('₱50')
    expect(html).toContain('Boxy &lt;Tee&gt;')
  })

  it('leaves out the amount when the reward is off, and renders nothing without products', () => {
    const html = renderFitUploadPromo(
      [{ name: 'Tee', slug: 't' }],
      { enabled: false, amountCents: 5000 },
      'https://s',
    )
    expect(html).not.toContain('₱')
    expect(
      renderFitUploadPromo(
        [],
        { enabled: true, amountCents: 5000 },
        'https://s',
      ),
    ).toBe('')
  })
})
