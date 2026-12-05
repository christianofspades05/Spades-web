import { useState } from 'react'
import { createFileRoute, Link, useRouter } from '@tanstack/react-router'
import {
  CALL_ATTEMPTS_BEFORE_CANCEL,
  listCallList,
  logUnansweredCall,
  resolveOrderCall,
} from '#/server/admin/order-calls'
import type { CallListRow } from '#/server/admin/order-calls'
import { formatCentsAsPHP } from '#/lib/utils/money'
import { getErrorMessage } from '#/lib/utils/errors'
import { PageHeader } from '#/components/admin/PageHeader'
import { Badge, StatusBadge } from '#/components/admin/Badge'
import {
  buttonSecondaryClassName,
  tableCellClassName,
  tableHeadClassName,
  tableRowClassName,
  tableWrapperClassName,
} from '#/components/admin/ui'

export const Route = createFileRoute('/admin/orders/to-call')({
  loader: () => listCallList(),
  component: ToCallPage,
})

function formatWhen(iso: string): string {
  return new Date(iso).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

function ToCallPage() {
  const rows = Route.useLoaderData()

  return (
    <div className="w-full px-4 py-6 sm:px-8 sm:py-10">
      <PageHeader
        title="To Call"
        subtitle={`Customers staff need to reach about their order. After ${CALL_ATTEMPTS_BEFORE_CANCEL} unanswered calls the order can be cancelled.`}
      />
      {rows.length === 0 ? (
        <p className="text-sm text-neutral-500">
          No one to call right now. Log &ldquo;No answer&rdquo; on an
          order&apos;s page to add it here.
        </p>
      ) : (
        <div className={tableWrapperClassName}>
          <table className="w-full text-sm">
            <thead>
              <tr>
                <th className={tableHeadClassName}>Order</th>
                <th className={tableHeadClassName}>Customer</th>
                <th className={tableHeadClassName}>Reason</th>
                <th className={tableHeadClassName}>Calls</th>
                <th className={tableHeadClassName}>Last call</th>
                <th className={tableHeadClassName}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <CallRow key={row.orderId} row={row} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

function CallRow({ row }: { row: CallListRow }) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const attempts = row.attempts.length
  const canCancel = attempts >= CALL_ATTEMPTS_BEFORE_CANCEL
  const last = row.attempts.at(-1)

  async function run(action: () => Promise<unknown>) {
    setBusy(true)
    setError(null)
    try {
      await action()
      await router.invalidate()
    } catch (err) {
      setError(getErrorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <tr className={tableRowClassName}>
      <td className={tableCellClassName}>
        <Link
          to="/admin/orders/$orderId"
          params={{ orderId: row.orderId }}
          className="font-medium text-neutral-900 underline-offset-2 hover:underline"
        >
          {row.orderNumber}
        </Link>
        <div className="mt-1 flex flex-wrap items-center gap-1 text-xs text-neutral-500">
          <StatusBadge kind="order" status={row.status} />
          <span>
            {formatCentsAsPHP(row.totalCents)}
            {row.isCod ? ' · COD' : ''}
          </span>
        </div>
      </td>
      <td className={tableCellClassName}>
        <div className="font-medium text-neutral-900">
          {row.customerName ?? '—'}
        </div>
        {row.phone && (
          <a
            href={`tel:${row.phone}`}
            className="text-sm text-blue-700 hover:underline"
          >
            {row.phone}
          </a>
        )}
      </td>
      <td className={`${tableCellClassName} max-w-xs`}>
        {row.reason && <div className="text-neutral-800">{row.reason}</div>}
        <div className="mt-1 text-xs text-neutral-500">
          {row.items.join(', ')}
        </div>
      </td>
      <td className={tableCellClassName}>
        <Badge
          tone={canCancel ? 'critical' : attempts > 0 ? 'warning' : 'neutral'}
        >
          {attempts}/{CALL_ATTEMPTS_BEFORE_CANCEL} calls
        </Badge>
        {canCancel && (
          <div className="mt-1 text-xs font-medium text-red-700">
            Can cancel
          </div>
        )}
      </td>
      <td className={`${tableCellClassName} text-xs text-neutral-500`}>
        {last ? (
          <>
            {formatWhen(last.createdAt)}
            {last.staffName ? ` · ${last.staffName}` : ''}
            {last.note ? <div>{last.note}</div> : null}
          </>
        ) : (
          `Added ${formatWhen(row.since)}`
        )}
      </td>
      <td className={tableCellClassName}>
        <div className="flex flex-wrap gap-2">
          {!canCancel && (
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void run(() =>
                  logUnansweredCall({ data: { orderId: row.orderId } }),
                )
              }
              className={`${buttonSecondaryClassName} px-2 py-1 text-xs`}
            >
              No answer
            </button>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void run(() =>
                resolveOrderCall({ data: { orderId: row.orderId } }),
              )
            }
            className={`${buttonSecondaryClassName} px-2 py-1 text-xs`}
          >
            Answered
          </button>
          {canCancel && (
            <Link
              to="/admin/orders/$orderId"
              params={{ orderId: row.orderId }}
              className="inline-flex items-center rounded-md bg-red-600 px-2 py-1 text-xs font-medium text-white hover:bg-red-700"
            >
              Cancel order
            </Link>
          )}
        </div>
        {error && <p className="mt-1 text-xs text-red-600">{error}</p>}
      </td>
    </tr>
  )
}
