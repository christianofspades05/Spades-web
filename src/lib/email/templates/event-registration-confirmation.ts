import { formatCents } from '#/lib/utils/money'

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

export interface EventRegistrationConfirmationEmailInput {
  eventName: string
  locationName: string
  startsAt: string
  endsAt: string
  fullName: string
  feeCents: number
  /** Set for a giveaway entry — swaps the "see you there" event copy for
   *  "you're entered, the draw is on …". endsAt is the draw date. */
  giveaway?: { instagramPostUrl: string | null }
}

export function eventRegistrationConfirmationSubject(
  eventName: string,
): string {
  return `You're registered — ${eventName}`
}

export function eventRegistrationConfirmationHtml(
  input: EventRegistrationConfirmationEmailInput,
): string {
  const start = new Date(input.startsAt)
  const end = new Date(input.endsAt)
  const dateOpts = {
    dateStyle: 'full',
    timeZone: 'Asia/Manila',
  } satisfies Intl.DateTimeFormatOptions
  const timeOpts = {
    timeStyle: 'short',
    timeZone: 'Asia/Manila',
  } satisfies Intl.DateTimeFormatOptions
  const startDate = start.toLocaleDateString('en-US', dateOpts)
  const endDate = end.toLocaleDateString('en-US', dateOpts)
  const startTime = start.toLocaleTimeString('en-US', timeOpts)
  const endTime = end.toLocaleTimeString('en-US', timeOpts)
  const formattedDate =
    startDate === endDate
      ? `${startDate}, ${startTime} – ${endTime}`
      : `${startDate}, ${startTime} – ${endDate}, ${endTime}`

  if (input.giveaway) {
    const drawAt = end.toLocaleString('en-US', {
      dateStyle: 'full',
      timeStyle: 'short',
      timeZone: 'Asia/Manila',
    })
    const igUrl = input.giveaway.instagramPostUrl
    return `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; max-width: 480px; margin: 0 auto; padding: 32px 20px; color: #171717;">
      <p style="font-size: 16px;">You're entered, ${escapeHtml(input.fullName)}!</p>
      <p style="font-size: 15px; line-height: 1.6; color: #404040;">
        You've joined <strong>${escapeHtml(input.eventName)}</strong>. Winners will be drawn on <strong>${escapeHtml(drawAt)}</strong>.
      </p>
      ${
        igUrl
          ? `<p style="font-size: 15px; line-height: 1.6; color: #404040;">
              Make sure you've also done the steps on our
              <a href="${escapeHtml(igUrl)}" style="color: #171717;">Instagram post</a>.
            </p>`
          : ''
      }
      <p style="margin-top: 10px; font-size: 12px; line-height: 1.5; color: #a3a3a3;">
        Good luck!
      </p>
    </div>
  `
  }

  return `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; max-width: 480px; margin: 0 auto; padding: 32px 20px; color: #171717;">
      <p style="font-size: 16px;">You're in, ${escapeHtml(input.fullName)}!</p>
      <p style="font-size: 15px; line-height: 1.6; color: #404040;">
        Your spot for <strong>${escapeHtml(input.eventName)}</strong> is confirmed.
      </p>

      <table style="width: 100%; border-collapse: collapse; margin: 16px 0; border-top: 1px solid #e5e5e5; padding-top: 8px;">
        <tr>
          <td style="padding: 6px 0; font-size: 13px; color: #737373;">When</td>
          <td style="padding: 6px 0; font-size: 13px; color: #171717; text-align: right;">${escapeHtml(formattedDate)}</td>
        </tr>
        <tr>
          <td style="padding: 6px 0; font-size: 13px; color: #737373;">Where</td>
          <td style="padding: 6px 0; font-size: 13px; color: #171717; text-align: right;">${escapeHtml(input.locationName)}</td>
        </tr>
        ${
          input.feeCents > 0
            ? `<tr>
                <td style="padding: 6px 0; font-size: 13px; color: #737373;">Fee paid</td>
                <td style="padding: 6px 0; font-size: 13px; color: #171717; text-align: right;">${formatCents(input.feeCents, 'PHP')}</td>
              </tr>`
            : ''
        }
      </table>

      <p style="margin-top: 10px; font-size: 12px; line-height: 1.5; color: #a3a3a3;">
        See you there!
      </p>
    </div>
  `
}
