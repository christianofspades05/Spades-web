import { Link } from '@tanstack/react-router'
import { Gift } from 'lucide-react'

/**
 * Christmas gift strip on the home page ("Christmas picks" → a
 * collection). Always server-rendered when a collection is set, shown by
 * CSS only while the season is live (.xmas-only), so cached HTML is the
 * same for everyone and nothing jumps in after load. Gold hairlines are
 * the theme's "accent 2" dividers.
 */
export function SeasonalGiftLink({
  title,
  collectionSlug,
}: {
  title: string
  collectionSlug: string
}) {
  return (
    <div className="xmas-only border-y border-[#d4af37]/50 bg-white dark:bg-neutral-950">
      <Link
        to="/collections/$slug"
        params={{ slug: collectionSlug }}
        className="mx-auto flex max-w-6xl items-center justify-center gap-2 px-6 py-4 text-sm font-semibold uppercase tracking-wider text-neutral-900 hover:underline dark:text-white"
      >
        <Gift
          aria-hidden="true"
          className="h-4 w-4 text-[#8a6d12] dark:text-[#d4af37]"
        />
        {title}
        <span aria-hidden="true">→</span>
      </Link>
    </div>
  )
}
