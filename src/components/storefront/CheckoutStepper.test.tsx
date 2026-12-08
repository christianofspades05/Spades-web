// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { CheckoutStepper } from './CheckoutStepper'

const actEnv = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
actEnv.IS_REACT_ACT_ENVIRONMENT = true

function render(complete: {
  contact: boolean
  delivery: boolean
  payment: boolean
}) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  act(() => {
    root.render(<CheckoutStepper complete={complete} />)
  })
  return { container, root }
}

describe('CheckoutStepper', () => {
  it('shows the three named steps and "Step 1 of 3"', () => {
    const { container, root } = render({
      contact: false,
      delivery: false,
      payment: false,
    })
    expect(container.textContent).toContain('Contact')
    expect(container.textContent).toContain('Delivery')
    expect(container.textContent).toContain('Payment')
    expect(container.textContent).toContain('Step 1 of 3 · Contact')
    expect(
      container.querySelector('[aria-current="step"]')?.textContent,
    ).toContain('Contact')
    act(() => root.unmount())
  })

  it('marks a finished step that is not current as done', () => {
    const { container, root } = render({
      contact: true,
      delivery: true,
      payment: false,
    })
    // Contact is current (top of page), so only Delivery shows as done.
    expect(container.querySelectorAll('.sr-only').length).toBe(1)
    act(() => root.unmount())
  })
})
