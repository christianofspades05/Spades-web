import { describe, expect, it } from 'vitest'
import { shouldShowTabBar } from './MobileTabBar'

describe('shouldShowTabBar', () => {
  it.each(['/', '/products', '/collections/jorts', '/account', '/events'])(
    'shows on %s',
    (path) => expect(shouldShowTabBar(path)).toBe(true),
  )
  it.each([
    '/products/some-tee',
    '/cart',
    '/checkout',
    '/checkout/confirmation',
    '/admin',
    '/creator',
  ])('hides on %s', (path) => expect(shouldShowTabBar(path)).toBe(false))
})
