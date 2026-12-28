import { Card } from '#/components/admin/Card'
import type { PackingPhotoMessage } from '#/types/entities'

function when(iso: string): string {
  return new Date(iso).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

/** Whether the TikTok buyer got the photo of their packed order. */
export function PackingPhotoCard({
  message,
}: {
  message: Pick<
    PackingPhotoMessage,
    'status' | 'error' | 'sent_at' | 'attempted_at'
  >
}) {
  return (
    <Card className="p-5">
      <h2 className="text-sm font-semibold uppercase tracking-wide text-neutral-500">
        Packing photo
      </h2>
      {message.status === 'sent' ? (
        <p className="mt-2 text-sm text-neutral-900">
          Sent to the buyer in TikTok chat
          {message.sent_at && ` on ${when(message.sent_at)}`}.
        </p>
      ) : message.status === 'failed' ? (
        <>
          <p className="mt-2 text-sm text-red-600">
            Not sent. Scan the order in Shipmate and press Send to try again.
          </p>
          {message.error && (
            <p className="mt-1 text-xs break-words text-neutral-500">
              {message.error}
            </p>
          )}
        </>
      ) : (
        <p className="mt-2 text-sm text-neutral-500">
          Started sending {when(message.attempted_at)}.
        </p>
      )}
    </Card>
  )
}
