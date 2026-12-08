import { useEffect, useState } from 'react'
import { z } from 'zod'
import { createFileRoute, notFound } from '@tanstack/react-router'
import {
  getEventBySlug,
  listEventParticipantNames,
  listPublicGiveawayWinners,
} from '#/server/events/queries'
import { registerForEvent } from '#/server/events/register'
import type { CommunityEventRow } from '#/types/community-events'
import { formatCentsAsPHP } from '#/lib/utils/money'
import { getErrorMessage } from '#/lib/utils/errors'
import { STOREFRONT_CACHE_HEADERS } from '#/lib/utils/cache-control'
import {
  buttonPrimaryClassName,
  inputClassName,
  labelClassName,
} from '#/components/storefront/ui'

/** "Thursday, October 29, 2026, 9:00 PM – 11:00 PM" when start/end share a
 *  PH-local calendar day (the common case); spells out the end date too
 *  once an event crosses midnight. */
function formatEventSchedule(startsAtIso: string, endsAtIso: string): string {
  const start = new Date(startsAtIso)
  const end = new Date(endsAtIso)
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

  return startDate === endDate
    ? `${startDate}, ${startTime} – ${endTime}`
    : `${startDate}, ${startTime} – ${endDate}, ${endTime}`
}

export const Route = createFileRoute('/events/$slug')({
  headers: () => STOREFRONT_CACHE_HEADERS,
  validateSearch: z.object({
    registered: z.string().optional(),
    paymentFailed: z.boolean().optional(),
  }),
  loader: async ({ context, params }) => {
    if (context.storefrontScope.brand !== 'spades') throw notFound()
    const event = await getEventBySlug({ data: { slug: params.slug } })
    if (!event) throw notFound()
    // Giveaway entrants are never shown (the server fn refuses too).
    const isGiveaway = event.event_type === 'giveaway'
    const [participantNames, winnerNames] = await Promise.all([
      isGiveaway
        ? Promise.resolve([])
        : listEventParticipantNames({ data: { eventId: event.id } }),
      // First name + last initial only, formatted server-side.
      isGiveaway
        ? listPublicGiveawayWinners({ data: { eventId: event.id } })
        : Promise.resolve([]),
    ])
    return { event, participantNames, winnerNames }
  },
  component: EventDetailPage,
})

function EventDetailPage() {
  const { event, participantNames, winnerNames } = Route.useLoaderData()
  const search = Route.useSearch()
  const isGiveaway = event.event_type === 'giveaway'
  const soldOut =
    event.total_slots !== null && event.slots_reserved >= event.total_slots
  const slotsAvailable = Math.max(
    (event.total_slots ?? 0) - event.slots_reserved,
    0,
  )
  // The page HTML is CDN-cached, so "has the draw happened" is decided in
  // the browser after hydration (same approach as EventsSection.tsx).
  const [now, setNow] = useState<number | null>(null)
  useEffect(() => setNow(Date.now()), [])
  const giveawayClosed =
    isGiveaway && now !== null && new Date(event.ends_at).getTime() <= now

  const [fullName, setFullName] = useState('')
  const [age, setAge] = useState('')
  const [email, setEmail] = useState('')
  const [phone, setPhone] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [confirmed, setConfirmed] = useState(Boolean(search.registered))

  async function handleSubmit(formEvent: React.FormEvent) {
    formEvent.preventDefault()
    setSubmitting(true)
    setError(null)
    try {
      const result = await registerForEvent({
        data: {
          eventId: event.id,
          fullName,
          age: Number(age),
          email,
          phone,
        },
      })
      if (result.invoiceUrl) {
        window.location.href = result.invoiceUrl
        return
      }
      setConfirmed(true)
    } catch (err) {
      setError(getErrorMessage(err))
      setSubmitting(false)
    }
  }

  return (
    <div className="mx-auto max-w-5xl px-6 py-16">
      <div className="grid grid-cols-1 gap-10 lg:grid-cols-3">
        <div className="lg:col-span-2">
          {event.image_url && (
            <img
              src={event.image_url}
              alt=""
              className="mb-8 aspect-square w-full rounded-lg object-cover"
            />
          )}

          <h1 className="text-3xl font-semibold text-neutral-900 dark:text-neutral-50">
            {event.name}
          </h1>

          {isGiveaway ? (
            <GiveawayDetails event={event} />
          ) : (
            <div className="mt-4 space-y-1 text-neutral-600 dark:text-neutral-400">
              <p>{formatEventSchedule(event.starts_at, event.ends_at)}</p>
              <p>
                {event.location_name}
                {event.location_map_url && (
                  <>
                    {' — '}
                    <a
                      href={event.location_map_url}
                      target="_blank"
                      rel="noreferrer"
                      className="underline"
                    >
                      View on map
                    </a>
                  </>
                )}
              </p>
              <p className="font-medium text-neutral-900 dark:text-neutral-50">
                {event.fee_cents === 0
                  ? 'Free'
                  : formatCentsAsPHP(event.fee_cents)}
              </p>
              <p className={soldOut ? 'text-red-600' : ''}>
                {soldOut
                  ? 'Fully booked'
                  : `${slotsAvailable} of ${event.total_slots} slots available`}
              </p>
            </div>
          )}

          <div className="mt-10 rounded-lg border border-neutral-200 p-6 dark:border-neutral-800">
            {confirmed ? (
              <p className="text-neutral-900 dark:text-neutral-50">
                {isGiveaway
                  ? "You're entered! Don't forget the steps on our Instagram post. Good luck!"
                  : "You're registered! Check your email for confirmation."}
              </p>
            ) : giveawayClosed ? (
              <p className="text-neutral-500">
                This giveaway has closed — winners are being drawn.
              </p>
            ) : search.paymentFailed && !isGiveaway ? (
              <>
                <p className="mb-4 text-sm text-red-600">
                  Payment didn't go through — you can try registering again
                  below.
                </p>
                <RegistrationForm
                  soldOut={soldOut}
                  fullName={fullName}
                  setFullName={setFullName}
                  age={age}
                  setAge={setAge}
                  email={email}
                  setEmail={setEmail}
                  phone={phone}
                  setPhone={setPhone}
                  submitting={submitting}
                  error={error}
                  onSubmit={handleSubmit}
                  feeCents={event.fee_cents}
                  giveaway={isGiveaway}
                />
              </>
            ) : soldOut ? (
              <p className="text-neutral-500">
                This event is fully booked — check back in case a slot opens up.
              </p>
            ) : (
              <RegistrationForm
                soldOut={soldOut}
                fullName={fullName}
                setFullName={setFullName}
                age={age}
                setAge={setAge}
                email={email}
                setEmail={setEmail}
                phone={phone}
                setPhone={setPhone}
                submitting={submitting}
                error={error}
                onSubmit={handleSubmit}
                feeCents={event.fee_cents}
                giveaway={isGiveaway}
              />
            )}
          </div>
        </div>

        {isGiveaway ? (
          <WinnersList names={winnerNames} winnerCount={event.winner_count} />
        ) : (
          <ParticipantsList names={participantNames} />
        )}
      </div>
    </div>
  )
}

function GiveawayDetails({ event }: { event: CommunityEventRow }) {
  const drawAt = new Date(event.ends_at).toLocaleString('en-US', {
    dateStyle: 'full',
    timeStyle: 'short',
    timeZone: 'Asia/Manila',
  })
  return (
    <div className="mt-4">
      <p className="text-xs font-bold uppercase tracking-[0.2em] text-neutral-500">
        Giveaway
      </p>
      <dl className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
          <dt className="text-xs text-neutral-500">Prizes worth</dt>
          <dd className="mt-1 text-lg font-semibold text-neutral-900 dark:text-neutral-50">
            {formatCentsAsPHP(event.prize_worth_cents ?? 0)}
          </dd>
        </div>
        <div className="rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
          <dt className="text-xs text-neutral-500">Winners</dt>
          <dd className="mt-1 text-lg font-semibold text-neutral-900 dark:text-neutral-50">
            {event.winner_count}
          </dd>
        </div>
        <div className="rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
          <dt className="text-xs text-neutral-500">Draw (spin the wheel)</dt>
          <dd className="mt-1 text-sm font-semibold text-neutral-900 dark:text-neutral-50">
            {drawAt}
          </dd>
        </div>
      </dl>

      {event.join_steps.length > 0 && (
        <div className="mt-8">
          <h2 className="text-lg font-medium text-neutral-900 dark:text-neutral-50">
            How to join
          </h2>
          <ol className="mt-3 space-y-2 text-neutral-700 dark:text-neutral-300">
            {event.join_steps.map((step, i) => (
              <li key={i} className="flex gap-3">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-neutral-900 text-xs font-semibold text-white dark:bg-neutral-50 dark:text-neutral-900">
                  {i + 1}
                </span>
                <span>{step}</span>
              </li>
            ))}
          </ol>
        </div>
      )}

      {event.instagram_post_url && (
        <a
          href={event.instagram_post_url}
          target="_blank"
          rel="noreferrer"
          className={`${buttonPrimaryClassName} mt-6 inline-flex`}
        >
          Open the Instagram post
        </a>
      )}
    </div>
  )
}

function WinnersList({
  names,
  winnerCount,
}: {
  names: string[]
  winnerCount: number | null
}) {
  return (
    <aside className="lg:col-span-1">
      <div className="rounded-lg border border-neutral-200 p-6 dark:border-neutral-800">
        <h2 className="text-lg font-semibold text-neutral-900 dark:text-neutral-50">
          🏆 Winners
        </h2>
        {names.length === 0 ? (
          <p className="mt-3 text-sm text-neutral-500">
            Winners will be announced here after the draw.
          </p>
        ) : (
          <>
            <ol className="mt-4 space-y-2 text-neutral-900 dark:text-neutral-50">
              {names.map((name, i) => (
                <li key={`${name}-${i}`} className="flex gap-2 font-medium">
                  <span className="text-neutral-400 dark:text-neutral-600">
                    {i + 1}.
                  </span>
                  <span>{name}</span>
                </li>
              ))}
            </ol>
            {winnerCount !== null && names.length < winnerCount && (
              <p className="mt-3 text-xs text-neutral-500">
                {winnerCount - names.length} more to be drawn.
              </p>
            )}
            <p className="mt-3 text-xs text-neutral-500">
              Winners will be contacted by email or phone.
            </p>
          </>
        )}
      </div>
    </aside>
  )
}

function ParticipantsList({ names }: { names: string[] }) {
  return (
    <aside className="lg:col-span-1">
      <div className="rounded-lg border border-neutral-200 p-6 dark:border-neutral-800">
        <h2 className="text-lg font-semibold text-neutral-900 dark:text-neutral-50">
          Meet community participants
        </h2>
        {names.length === 0 ? (
          <p className="mt-3 text-sm text-neutral-500">
            No one's confirmed yet — be the first to join.
          </p>
        ) : (
          <ol className="mt-4 space-y-2 text-sm text-neutral-600 dark:text-neutral-400">
            {names.map((name, i) => (
              <li key={`${name}-${i}`} className="flex gap-2">
                <span className="text-neutral-400 dark:text-neutral-600">
                  {i + 1}.
                </span>
                <span>{name}</span>
              </li>
            ))}
          </ol>
        )}
      </div>
    </aside>
  )
}

function RegistrationForm({
  fullName,
  setFullName,
  age,
  setAge,
  email,
  setEmail,
  phone,
  setPhone,
  submitting,
  error,
  onSubmit,
  feeCents,
  giveaway,
}: {
  soldOut: boolean
  fullName: string
  setFullName: (v: string) => void
  age: string
  setAge: (v: string) => void
  email: string
  setEmail: (v: string) => void
  phone: string
  setPhone: (v: string) => void
  submitting: boolean
  error: string | null
  onSubmit: (event: React.FormEvent) => void
  feeCents: number
  giveaway: boolean
}) {
  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <h2 className="text-lg font-medium text-neutral-900 dark:text-neutral-50">
        {giveaway ? 'Join the giveaway' : 'Reserve your slot'}
      </h2>
      {error && <p className="text-sm text-red-600">{error}</p>}

      <div>
        <label className={labelClassName}>Full name</label>
        <input
          value={fullName}
          onChange={(e) => setFullName(e.target.value)}
          required
          className={`${inputClassName} w-full`}
        />
      </div>

      <div>
        <label className={labelClassName}>Age</label>
        <input
          type="number"
          min={0}
          max={130}
          value={age}
          onChange={(e) => setAge(e.target.value)}
          required
          className={`${inputClassName} w-full`}
        />
      </div>

      <div>
        <label className={labelClassName}>Email</label>
        <input
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          required
          className={`${inputClassName} w-full`}
        />
      </div>

      <div>
        <label className={labelClassName}>Phone</label>
        <input
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          required
          className={`${inputClassName} w-full`}
        />
      </div>

      <button
        type="submit"
        disabled={submitting}
        className={`${buttonPrimaryClassName} w-full`}
      >
        {submitting
          ? 'Please wait…'
          : giveaway
            ? 'Join giveaway'
            : feeCents === 0
              ? 'Reserve my slot'
              : `Pay ${formatCentsAsPHP(feeCents)} & reserve`}
      </button>
    </form>
  )
}
