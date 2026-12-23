// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react'
import { CommunityFitsSection } from './CommunityFitsSection'

// A plain anchor stands in for the router's Link (no router context in a
// unit test) — enough to check where each product link points.
vi.mock('@tanstack/react-router', () => ({
  Link: ({
    children,
    params,
    className,
    title,
  }: {
    children: React.ReactNode
    params: { slug: string }
    className?: string
    title?: string
  }) => (
    <a href={`/products/${params.slug}`} className={className} title={title}>
      {children}
    </a>
  ),
}))

afterEach(cleanup)

function fit(id: string) {
  return {
    id,
    instagramUrl: `https://www.instagram.com/p/${id}/`,
    imageUrl: `https://example.com/${id}.jpg`,
    handle: `user${id}`,
    products: [],
  }
}

describe('CommunityFitsSection', () => {
  it('keeps the server-sent photos first and appends the rest from loadRest without duplicates', async () => {
    const loadRest = vi.fn(() =>
      Promise.resolve([fit('3'), fit('1'), fit('4'), fit('2')]),
    )
    render(
      <CommunityFitsSection fits={[fit('1'), fit('2')]} loadRest={loadRest} />,
    )

    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: /^View @/ })).toHaveLength(
        4,
      ),
    )
    expect(loadRest).toHaveBeenCalledTimes(1)
    expect(
      screen
        .getAllByRole('button', { name: /^View @/ })
        .map((b) => b.getAttribute('aria-label')),
    ).toEqual([
      "View @user1's photo",
      "View @user2's photo",
      "View @user3's photo",
      "View @user4's photo",
    ])
  })

  it('renders nothing with no posts', () => {
    const { container } = render(<CommunityFitsSection fits={[]} />)
    expect(container.innerHTML).toBe('')
  })

  it('links the handle to Instagram, shows tagged products, and opens the photo full-size', () => {
    render(
      <CommunityFitsSection
        fits={[
          {
            id: '1',
            instagramUrl: 'https://www.instagram.com/p/ABC/',
            imageUrl: 'https://example.com/a.jpg',
            handle: 'lowjell',
            products: [
              {
                id: 'p1',
                slug: 'boxy-tee',
                name: 'Boxy Tee',
                image: 'https://example.com/tee.jpg',
              },
              { id: 'p2', slug: 'jorts', name: 'Jorts', image: null },
            ],
          },
        ]}
      />,
    )
    expect(screen.getByRole('heading').textContent).toMatch(/community fits/i)
    // The @handle opens the Instagram post in a new tab.
    const handle = screen.getByRole('link', { name: '@lowjell on Instagram' })
    expect(handle.getAttribute('href')).toBe('https://www.instagram.com/p/ABC/')
    expect(handle.getAttribute('target')).toBe('_blank')
    expect(handle.getAttribute('rel')).toContain('noopener')
    // "Shop:" line plus a small photo for every tagged product.
    const shop = screen.getByRole('link', { name: /Shop: Boxy Tee/ })
    expect(shop.getAttribute('href')).toBe('/products/boxy-tee')
    expect(
      screen.getByRole('link', { name: 'Boxy Tee' }).querySelector('img'),
    ).toBeTruthy()
    expect(
      screen.getByRole('link', { name: 'Jorts' }).getAttribute('href'),
    ).toBe('/products/jorts')

    // Tapping the photo opens it full-size with every tagged product.
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(
      screen.getByRole('button', { name: "View @lowjell's photo" }),
    )
    const dialog = screen.getByRole('dialog')
    expect(dialog.querySelector('img')).toBeTruthy()
    expect(
      screen.getByRole('link', { name: 'Shop: Jorts' }).getAttribute('href'),
    ).toBe('/products/jorts')
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
