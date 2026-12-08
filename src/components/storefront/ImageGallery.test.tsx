// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { ImageGallery } from './ImageGallery'

const actEnv = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
actEnv.IS_REACT_ACT_ENVIRONMENT = true

function pointer(type: string, x: number, y = 100) {
  const event = new MouseEvent(type, { bubbles: true, clientX: x, clientY: y })
  Object.assign(event, { pointerId: 1, pointerType: 'touch' })
  return event
}

function setup() {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  act(() => {
    root.render(
      <ImageGallery images={['/a.jpg', '/b.jpg', '/c.jpg']} alt="Tee" />,
    )
  })
  const frame = container.querySelector<HTMLDivElement>(
    '[aria-roledescription="carousel"]',
  )!
  frame.setPointerCapture = () => {}
  Object.defineProperty(frame, 'offsetWidth', { value: 300 })
  const track = frame.firstElementChild as HTMLElement
  function swipe(fromX: number, toX: number, y = 100) {
    act(() => {
      frame.dispatchEvent(pointer('pointerdown', fromX))
      frame.dispatchEvent(pointer('pointermove', (fromX + toX) / 2, y))
      frame.dispatchEvent(pointer('pointermove', toX, y))
      frame.dispatchEvent(pointer('pointerup', toX, y))
    })
  }
  return { root, track, swipe }
}

describe('ImageGallery swipe', () => {
  it('swipes left to the next photo and right back', () => {
    const { root, track, swipe } = setup()
    expect(track.style.transform).toContain('calc(0%')
    swipe(250, 100)
    expect(track.style.transform).toContain('-100%')
    swipe(100, 250)
    expect(track.style.transform).toContain('calc(0%')
    act(() => root.unmount())
  })

  it('ignores a mostly vertical drag (page scroll)', () => {
    const { root, track, swipe } = setup()
    act(() => {
      swipe(200, 190, 400)
    })
    expect(track.style.transform).toContain('calc(0%')
    act(() => root.unmount())
  })

  it('does not go past the last photo', () => {
    const { root, track, swipe } = setup()
    swipe(250, 100)
    swipe(250, 100)
    swipe(250, 100)
    expect(track.style.transform).toContain('-200%')
    act(() => root.unmount())
  })
})
