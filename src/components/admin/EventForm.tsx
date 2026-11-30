import { useState } from 'react'
import { createEventImageUploadUrl } from '#/server/admin/events'
import { getSupabaseBrowserClient } from '#/lib/supabase/client'
import { resizeImageFile } from '#/lib/utils/file'
import {
  storeLocalDateTimeToUtcIso,
  utcIsoToStoreLocalDateTimeInput,
} from '#/lib/utils/date-range'
import { centsToPesos } from '#/lib/utils/money'
import { getErrorMessage } from '#/lib/utils/errors'
import type { EventInput } from '#/lib/validation/events'
import type {
  CommunityEventRow,
  CommunityEventType,
} from '#/types/community-events'
import { Card } from '#/components/admin/Card'
import {
  buttonPrimaryClassName,
  buttonSecondaryClassName,
  inputClassName,
  labelClassName,
} from '#/components/admin/ui'

export function EventForm({
  event,
  onSubmit,
  submitLabel,
}: {
  event?: CommunityEventRow
  onSubmit: (data: EventInput) => Promise<void>
  submitLabel: string
}) {
  const [eventType, setEventType] = useState<CommunityEventType>(
    event?.event_type ?? 'regular',
  )
  const isGiveaway = eventType === 'giveaway'
  const [name, setName] = useState(event?.name ?? '')
  const [locationName, setLocationName] = useState(
    event?.event_type === 'giveaway' ? '' : (event?.location_name ?? ''),
  )
  const [locationMapUrl, setLocationMapUrl] = useState(
    event?.location_map_url ?? '',
  )
  const [imageUrl, setImageUrl] = useState(event?.image_url ?? '')
  const [latitude, setLatitude] = useState(
    event?.latitude != null ? String(event.latitude) : '',
  )
  const [longitude, setLongitude] = useState(
    event?.longitude != null ? String(event.longitude) : '',
  )
  const [locating, setLocating] = useState(false)
  const [startsAt, setStartsAt] = useState(
    event ? utcIsoToStoreLocalDateTimeInput(event.starts_at) : '',
  )
  const [endsAt, setEndsAt] = useState(
    event ? utcIsoToStoreLocalDateTimeInput(event.ends_at) : '',
  )
  const [totalSlots, setTotalSlots] = useState(String(event?.total_slots ?? 20))
  const [prizeWorthPesos, setPrizeWorthPesos] = useState(
    event?.prize_worth_cents != null
      ? String(centsToPesos(event.prize_worth_cents))
      : '',
  )
  const [winnerCount, setWinnerCount] = useState(
    String(event?.winner_count ?? 1),
  )
  const [instagramPostUrl, setInstagramPostUrl] = useState(
    event?.instagram_post_url ?? '',
  )
  const [joinSteps, setJoinSteps] = useState<string[]>(
    event?.join_steps.length ? event.join_steps : [''],
  )
  const [feePesos, setFeePesos] = useState(
    event ? String(centsToPesos(event.fee_cents)) : '0',
  )
  const [isActive, setIsActive] = useState(event?.is_active ?? true)
  const [uploading, setUploading] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function handleImageUpload(file: File) {
    setUploading(true)
    setError(null)
    try {
      const resized = await resizeImageFile(file, 2000)
      const { path, token, publicUrl } = await createEventImageUploadUrl({
        data: { fileName: resized.name },
      })
      const { error: uploadError } = await getSupabaseBrowserClient()
        .storage.from('community-events')
        .uploadToSignedUrl(path, token, resized)
      if (uploadError) throw uploadError
      setImageUrl(publicUrl)
    } catch (err) {
      setError(getErrorMessage(err))
    } finally {
      setUploading(false)
    }
  }

  async function handleSubmit(formEvent: React.FormEvent) {
    formEvent.preventDefault()
    setSubmitting(true)
    setError(null)
    try {
      const common = {
        name,
        imageUrl,
        startsAt: storeLocalDateTimeToUtcIso(startsAt),
        endsAt: storeLocalDateTimeToUtcIso(endsAt),
        isActive,
      }
      await onSubmit(
        isGiveaway
          ? {
              ...common,
              eventType: 'giveaway',
              locationName: '',
              feePesos: 0,
              prizeWorthPesos: Number(prizeWorthPesos),
              winnerCount: Number(winnerCount),
              instagramPostUrl,
              joinSteps: joinSteps.map((s) => s.trim()).filter(Boolean),
            }
          : {
              ...common,
              eventType: 'regular',
              locationName,
              locationMapUrl,
              latitude: latitude ? Number(latitude) : undefined,
              longitude: longitude ? Number(longitude) : undefined,
              totalSlots: Number(totalSlots),
              feePesos: Number(feePesos),
              joinSteps: [],
            },
      )
    } catch (err) {
      setError(getErrorMessage(err))
      setSubmitting(false)
    }
  }

  return (
    <Card className="p-5">
      <form onSubmit={handleSubmit} className="space-y-4">
        {error && <p className="text-sm text-red-600">{error}</p>}

        <div>
          <label className={labelClassName}>Event type</label>
          <div className="grid grid-cols-2 gap-2">
            {(
              [
                ['regular', 'Regular event', 'In person, with slots and a fee'],
                ['giveaway', 'Giveaway', 'Unlimited entries, prizes to win'],
              ] as const
            ).map(([value, title, hint]) => (
              <button
                key={value}
                type="button"
                onClick={() => setEventType(value)}
                aria-pressed={eventType === value}
                className={`rounded-md border px-3 py-2 text-left text-sm transition ${
                  eventType === value
                    ? 'border-neutral-900 bg-neutral-900 text-white'
                    : 'border-neutral-300 text-neutral-700 hover:border-neutral-500'
                }`}
              >
                <span className="block font-medium">{title}</span>
                <span
                  className={`block text-xs ${eventType === value ? 'text-neutral-300' : 'text-neutral-500'}`}
                >
                  {hint}
                </span>
              </button>
            ))}
          </div>
        </div>

        <div>
          <label className={labelClassName}>
            {isGiveaway ? 'Giveaway name' : 'Event name'}
          </label>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            className={`${inputClassName} w-full`}
          />
        </div>

        <div>
          <label className={labelClassName}>Banner image</label>
          {imageUrl && (
            <img
              src={imageUrl}
              alt=""
              className="mb-2 aspect-square w-full max-w-xs rounded-md border border-neutral-200 object-cover"
            />
          )}
          {/* The native file input's "Choose File" text renders almost
              invisible in the admin theme, so it's hidden behind a normal
              button-styled label instead. */}
          <div className="flex flex-wrap items-center gap-2">
            <label
              className={`${buttonSecondaryClassName} cursor-pointer ${uploading ? 'pointer-events-none opacity-50' : ''}`}
            >
              {uploading
                ? 'Uploading…'
                : imageUrl
                  ? 'Change image'
                  : 'Upload image'}
              <input
                type="file"
                accept="image/*"
                disabled={uploading}
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  if (file) void handleImageUpload(file)
                  e.target.value = ''
                }}
                className="sr-only"
              />
            </label>
            {imageUrl && !uploading && (
              <button
                type="button"
                onClick={() => setImageUrl('')}
                className="text-xs font-medium text-neutral-600 underline hover:text-neutral-900"
              >
                Remove
              </button>
            )}
          </div>
          <p className="mt-1 text-xs text-neutral-500">
            Square images look best (shown on the homepage and Events page).
          </p>
        </div>

        {!isGiveaway && (
          <>
            <div>
              <label className={labelClassName}>Place</label>
              <input
                value={locationName}
                onChange={(e) => setLocationName(e.target.value)}
                placeholder="e.g. Spades Flagship Store, Makati"
                required
                className={`${inputClassName} w-full`}
              />
            </div>

            <div>
              <label className={labelClassName}>
                Google Maps link (optional)
              </label>
              <input
                type="url"
                value={locationMapUrl}
                onChange={(e) => setLocationMapUrl(e.target.value)}
                placeholder="https://maps.google.com/..."
                className={`${inputClassName} w-full`}
              />
            </div>

            <div>
              <div className="mb-1 flex items-center justify-between">
                <label className={labelClassName}>
                  Coordinates (optional — powers the "event near you" popup)
                </label>
                <button
                  type="button"
                  disabled={locating}
                  onClick={() => {
                    setLocating(true)
                    navigator.geolocation.getCurrentPosition(
                      (pos) => {
                        setLatitude(String(pos.coords.latitude))
                        setLongitude(String(pos.coords.longitude))
                        setLocating(false)
                      },
                      () => setLocating(false),
                    )
                  }}
                  className="text-xs font-medium text-neutral-600 underline hover:text-neutral-900"
                >
                  {locating ? 'Locating…' : 'Use my current location'}
                </button>
              </div>
              <div className="grid grid-cols-2 gap-4">
                <input
                  type="number"
                  step="any"
                  value={latitude}
                  onChange={(e) => setLatitude(e.target.value)}
                  placeholder="Latitude"
                  className={`${inputClassName} w-full`}
                />
                <input
                  type="number"
                  step="any"
                  value={longitude}
                  onChange={(e) => setLongitude(e.target.value)}
                  placeholder="Longitude"
                  className={`${inputClassName} w-full`}
                />
              </div>
              <p className="mt-1 text-xs text-neutral-500">
                Leave blank to skip the proximity popup for this event. "Use my
                current location" only makes sense if you're at the venue right
                now.
              </p>
            </div>
          </>
        )}

        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className={labelClassName}>
              {isGiveaway ? 'Entries open' : 'Starts'}
            </label>
            <input
              type="datetime-local"
              value={startsAt}
              onChange={(e) => setStartsAt(e.target.value)}
              required
              className={`${inputClassName} w-full`}
            />
          </div>
          <div>
            <label className={labelClassName}>
              {isGiveaway ? 'Draw date (spin the wheel)' : 'Ends'}
            </label>
            <input
              type="datetime-local"
              value={endsAt}
              onChange={(e) => setEndsAt(e.target.value)}
              required
              className={`${inputClassName} w-full`}
            />
          </div>
        </div>

        {isGiveaway ? (
          <>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className={labelClassName}>Prize worth (₱)</label>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  value={prizeWorthPesos}
                  onChange={(e) => setPrizeWorthPesos(e.target.value)}
                  placeholder="e.g. 5000"
                  required
                  className={`${inputClassName} w-full`}
                />
              </div>
              <div>
                <label className={labelClassName}>Number of winners</label>
                <input
                  type="number"
                  min={1}
                  value={winnerCount}
                  onChange={(e) => setWinnerCount(e.target.value)}
                  required
                  className={`${inputClassName} w-full`}
                />
              </div>
            </div>

            <div>
              <label className={labelClassName}>Instagram post link</label>
              <input
                type="url"
                value={instagramPostUrl}
                onChange={(e) => setInstagramPostUrl(e.target.value)}
                placeholder="https://www.instagram.com/p/..."
                required
                className={`${inputClassName} w-full`}
              />
            </div>

            <div>
              <label className={labelClassName}>How to join</label>
              <div className="space-y-2">
                {joinSteps.map((step, i) => (
                  <div key={i} className="flex items-center gap-2">
                    <span className="w-5 shrink-0 text-right text-sm text-neutral-400">
                      {i + 1}.
                    </span>
                    <input
                      value={step}
                      onChange={(e) =>
                        setJoinSteps((prev) =>
                          prev.map((s, j) => (j === i ? e.target.value : s)),
                        )
                      }
                      placeholder={
                        i === 0
                          ? 'e.g. Like and share this post'
                          : 'e.g. Follow the steps in the comments'
                      }
                      className={`${inputClassName} w-full`}
                    />
                    {joinSteps.length > 1 && (
                      <button
                        type="button"
                        onClick={() =>
                          setJoinSteps((prev) => prev.filter((_, j) => j !== i))
                        }
                        className="shrink-0 text-xs text-neutral-500 underline hover:text-neutral-900"
                      >
                        Remove
                      </button>
                    )}
                  </div>
                ))}
              </div>
              {joinSteps.length < 20 && (
                <button
                  type="button"
                  onClick={() => setJoinSteps((prev) => [...prev, ''])}
                  className="mt-2 text-xs font-medium text-neutral-600 underline hover:text-neutral-900"
                >
                  + Add a step
                </button>
              )}
              <p className="mt-1 text-xs text-neutral-500">
                Giveaways are free with unlimited entries. Visitors never see
                who joined or how many.
              </p>
            </div>
          </>
        ) : (
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className={labelClassName}>Number of slots</label>
              <input
                type="number"
                min={1}
                value={totalSlots}
                onChange={(e) => setTotalSlots(e.target.value)}
                required
                className={`${inputClassName} w-full`}
              />
            </div>
            <div>
              <label className={labelClassName}>Fee (₱, 0 = free)</label>
              <input
                type="number"
                min={0}
                step="0.01"
                value={feePesos}
                onChange={(e) => setFeePesos(e.target.value)}
                required
                className={`${inputClassName} w-full`}
              />
            </div>
          </div>
        )}

        <label className="flex items-center gap-2 text-sm text-neutral-700">
          <input
            type="checkbox"
            checked={isActive}
            onChange={(e) => setIsActive(e.target.checked)}
          />
          Active (visible on the storefront)
        </label>

        <button
          type="submit"
          disabled={submitting || uploading}
          className={buttonPrimaryClassName}
        >
          {submitting ? 'Saving…' : submitLabel}
        </button>
      </form>
    </Card>
  )
}
