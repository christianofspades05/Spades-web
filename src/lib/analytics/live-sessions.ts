/**
 * The shop's five daily LIVE sessions (store time, UTC+8). `from`/`to` are
 * hours, and together they cover the whole day: the unused hours around a
 * session go to it, so a LIVE that starts early or late still has a home.
 * `to` past 24 runs into the next morning.
 *
 * The afternoon session's hours vary (2-5, 2-6, 3-5 or 3-6 PM), so it is
 * one session covering all of them.
 */
export const LIVE_SESSIONS = [
  { id: 'early', label: '5 AM – 9 AM', from: 3.5, to: 9.5 },
  { id: 'morning', label: '10 AM – 2 PM', from: 9.5, to: 14 },
  { id: 'afternoon', label: '2 PM – 6 PM', from: 14, to: 18 },
  { id: 'evening', label: '6 PM – 10 PM', from: 18, to: 22 },
  { id: 'late', label: '10 PM – 2 AM', from: 22, to: 27.5 },
] as const

export type LiveSessionId = (typeof LIVE_SESSIONS)[number]['id']
export const LIVE_SESSION_IDS = LIVE_SESSIONS.map((s) => s.id) as [
  LiveSessionId,
  ...LiveSessionId[],
]

const HOUR_MS = 3_600_000

/** The session a LIVE spent the most time in; the earlier one on a tie. */
export function liveSessionOf(
  startedAt: string,
  endedAt: string | null,
): LiveSessionId {
  const storeHours = Date.parse(startedAt) / HOUR_MS + 8
  const start = storeHours % 24
  // No end time yet: go by when it started.
  const length = endedAt
    ? (Date.parse(endedAt) - Date.parse(startedAt)) / HOUR_MS
    : 0
  const end = start + Math.max(length, 1 / 60)

  let best: { id: LiveSessionId; hours: number } | null = null
  // Yesterday's, today's and tomorrow's sessions, in time order.
  for (const day of [-24, 0, 24]) {
    for (const { id, from, to } of LIVE_SESSIONS) {
      const hours = Math.min(end, to + day) - Math.max(start, from + day)
      if (hours > 0 && (!best || hours > best.hours + 1e-6)) {
        best = { id, hours }
      }
    }
  }
  return best?.id ?? 'late'
}
