import { useEffect, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { Camera } from 'lucide-react'
import { countPendingCommunityFits } from '#/server/admin/community-fit-moderation'

/** Admin home to-do: customer photo uploads waiting for review. Renders
 *  nothing when there are none (or the count can't be loaded). */
export function PendingFitsNotice() {
  const [count, setCount] = useState(0)

  useEffect(() => {
    countPendingCommunityFits()
      .then((result) => setCount(result.count))
      .catch(() => setCount(0))
  }, [])

  if (count === 0) return null
  return (
    <Link
      to="/admin/community-fits"
      search={{ tab: 'pending' }}
      className="mb-6 flex items-center gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 hover:bg-amber-100"
    >
      <Camera size={18} className="shrink-0" />
      <span>
        <strong>
          {count} customer photo{count === 1 ? '' : 's'}
        </strong>{' '}
        waiting for review in Community Fits.
      </span>
      <span className="ml-auto font-semibold">Review →</span>
    </Link>
  )
}
