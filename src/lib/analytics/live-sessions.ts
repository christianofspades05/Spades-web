/**
 * The shop's five daily LIVE sessions, in store time (UTC+8). All hours are
 * counted from midnight of the day the session belongs to, so the late
 * session ends at 26 (2 AM the next morning).
 *
 * `from`/`to` are the hours that lean towards a session; together they cover
 * the whole day so an early or late start still has a home. `starts`/`ends`
 * are the real schedule. The afternoon session varies (2-5, 2-6, 3-5 or
 * 3-6 PM), so it has two of each and the nearest one applies.
 */
export const LIVE_SESSIONS = [
  {
    id: 'early',
    label: '5 AM – 9 AM',
    from: 3.5,
    to: 9.5,
    starts: [5],
    ends: [9],
  },
  {
    id: 'morning',
    label: '10 AM – 2 PM',
    from: 9.5,
    to: 14,
    starts: [10],
    ends: [14],
  },
  {
    id: 'afternoon',
    label: '2 PM – 6 PM',
    from: 14,
    to: 18,
    starts: [14, 15],
    ends: [17, 18],
  },
  {
    id: 'evening',
    label: '6 PM – 10 PM',
    from: 18,
    to: 22,
    starts: [18],
    ends: [22],
  },
  {
    id: 'late',
    label: '10 PM – 2 AM',
    from: 22,
    to: 27.5,
    starts: [22],
    ends: [26],
  },
] as const

export type LiveSessionId = (typeof LIVE_SESSIONS)[number]['id']
export const LIVE_SESSION_IDS = LIVE_SESSIONS.map((s) => s.id) as [
  LiveSessionId,
  ...LiveSessionId[],
]

const HOUR_MS = 3_600_000
/** The day turns over at 3:30 AM: a 12:57 AM LIVE is last night's. */
const DAY_STARTS_AT = 3.5
/** Further outside the schedule than this and it's a custom LIVE. */
const CUSTOM_MARGIN_HOURS = 0.5

export interface LivePlacement {
  /** 'custom' when the LIVE doesn't fit any session, like 8 PM – 2 AM. */
  session: LiveSessionId | 'custom'
  /** The day it belongs to, YYYY-MM-DD. */
  date: string
  /** Hours from midnight of `date`. */
  start: number
  end: number | null
  /** The hours it was scheduled for; null for custom LIVEs. */
  schedule: { start: number; end: number } | null
}

function nearest(options: readonly number[], hour: number): number {
  return options.reduce((a, b) =>
    Math.abs(b - hour) < Math.abs(a - hour) ? b : a,
  )
}

export function placeLive(
  startedAt: string,
  endedAt: string | null,
): LivePlacement {
  const storeHours = Date.parse(startedAt) / HOUR_MS + 8
  const day = Math.floor((storeHours - DAY_STARTS_AT) / 24)
  const start = storeHours - day * 24
  const end = endedAt
    ? start + (Date.parse(endedAt) - Date.parse(startedAt)) / HOUR_MS
    : null
  const date = new Date(day * 24 * HOUR_MS).toISOString().slice(0, 10)

  // The session it spent the most time in, the earlier one on a tie. With
  // no end time yet, whichever it started in.
  let best: (typeof LIVE_SESSIONS)[number] = LIVE_SESSIONS[0]
  let bestHours = 0
  for (const s of LIVE_SESSIONS) {
    const hours =
      Math.min(end ?? start + 1 / 60, s.to) - Math.max(start, s.from)
    if (hours > bestHours + 1e-6) {
      best = s
      bestHours = hours
    }
  }

  const schedule = {
    start: nearest(best.starts, start),
    end:
      end === null ? best.ends[best.ends.length - 1] : nearest(best.ends, end),
  }
  const fits =
    start >= schedule.start - CUSTOM_MARGIN_HOURS &&
    (end === null || end <= schedule.end + CUSTOM_MARGIN_HOURS)
  return fits
    ? { session: best.id, date, start, end, schedule }
    : { session: 'custom', date, start, end, schedule: null }
}

/** 20 → "8 PM", 25.5 → "1:30 AM". */
export function formatHour(hour: number): string {
  const minutes = Math.round(hour * 60) % (24 * 60)
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  return `${h % 12 || 12}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h < 12 ? 'AM' : 'PM'}`
}
