import { useEffect, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { TriangleAlert } from 'lucide-react'
import { listDeliveryProblems } from '#/server/admin/delivery-problems'
import type { DeliveryProblem } from '#/server/admin/delivery-problems'
import { useVisibleInterval } from '#/lib/hooks/useVisibleInterval'

const POLL_MS = 120_000

const TIME = new Intl.DateTimeFormat('en-PH', {
  hour: 'numeric',
  minute: '2-digit',
  timeZone: 'Asia/Manila',
})

/** Admin Home warning: packing photos, videos and emails that didn't reach
 *  customers. Renders nothing when everything went out. */
export function DeliveryProblemsNotice() {
  const [problems, setProblems] = useState<DeliveryProblem[]>([])

  function load() {
    listDeliveryProblems()
      .then(setProblems)
      // Keep what's shown: a failed refresh doesn't mean the problems are gone.
      .catch((err: unknown) => console.error(err))
  }
  useEffect(load, [])
  useVisibleInterval(load, POLL_MS)

  if (problems.length === 0) return null
  return (
    <details className="mb-6 rounded-lg border border-red-200 bg-red-50 text-sm text-red-900">
      <summary className="flex cursor-pointer items-center gap-3 px-4 py-3">
        <TriangleAlert size={18} className="shrink-0" />
        <span>
          <strong>
            {problems.length} customer message{problems.length === 1 ? '' : 's'}
          </strong>{' '}
          not sent in the last day.
        </span>
        <span className="ml-auto font-semibold whitespace-nowrap">Show</span>
      </summary>
      <ul className="max-h-80 divide-y divide-red-100 overflow-y-auto border-t border-red-200">
        {problems.map((p) => (
          <li key={p.key} className="flex items-start gap-3 px-4 py-2">
            <span className="min-w-0 flex-1 break-words">{p.message}</span>
            <span className="shrink-0 text-red-700">
              {TIME.format(new Date(p.since))}
            </span>
            {p.orderId && (
              <Link
                to="/admin/orders/$orderId"
                params={{ orderId: p.orderId }}
                className="shrink-0 font-semibold underline"
              >
                Order
              </Link>
            )}
          </li>
        ))}
      </ul>
    </details>
  )
}
