import { useEffect, useState } from 'react'
import { Link, createFileRoute, useRouter } from '@tanstack/react-router'
import {
  getSeasonalThemeSettings,
  setSeasonalTheme,
} from '#/server/admin/seasonal-theme'
import type { SeasonalThemeRow } from '#/server/admin/seasonal-theme'
import { getBrandPreviewUrl } from '#/server/storefront/domain'
import {
  formatCutoffLabel,
  resolveActiveTheme,
  splitOnDatePlaceholder,
} from '#/lib/theme/seasonal'
import type { SeasonalThemeMode } from '#/lib/theme/seasonal'
import { getErrorMessage } from '#/lib/utils/errors'
import { PageHeader } from '#/components/admin/PageHeader'
import { Card } from '#/components/admin/Card'
import { Badge } from '#/components/admin/Badge'
import {
  buttonPrimaryClassName,
  buttonSecondaryClassName,
  inputClassName,
  labelClassName,
} from '#/components/admin/ui'

// The Christmas theme is Spades-only for now (Ysrael / Aspire 365 always
// show their normal look).
const BRAND = 'spades' as const

const DEFAULT_ANNOUNCEMENT =
  '🎄 Christmas drop is live · Order by {date} for delivery before Christmas'
const DEFAULT_ANNOUNCEMENT_AFTER =
  'Orders after {date} may arrive after Christmas.'

// Manila is UTC+8 all year (no daylight saving), so a fixed offset is exact.
const MANILA_OFFSET_MS = 8 * 60 * 60 * 1000

/** ISO timestamp → "YYYY-MM-DDTHH:mm" in Manila time, for datetime-local. */
function toManilaInput(iso: string | null): string {
  if (!iso) return ''
  const ms = Date.parse(iso)
  if (Number.isNaN(ms)) return ''
  return new Date(ms + MANILA_OFFSET_MS).toISOString().slice(0, 16)
}

/** datetime-local value (Manila) → ISO with +08:00. `endOfMinute` keeps an
 *  end time like 23:59 inclusive through 23:59:59. */
function fromManilaInput(value: string, endOfMinute = false): string | null {
  if (!value) return null
  return `${value}:${endOfMinute ? '59' : '00'}+08:00`
}

/** "YYYY-MM-DD" (Manila) for the cutoff date input. */
function toManilaDateInput(iso: string | null): string {
  return toManilaInput(iso).slice(0, 10)
}

export const Route = createFileRoute('/admin/storefront/theme')({
  loader: () => getSeasonalThemeSettings({ data: { brand: BRAND } }),
  component: ThemeSettingsPage,
})

interface FormState {
  mode: SeasonalThemeMode
  scheduleStart: string
  scheduleEnd: string
  announcementEnabled: boolean
  announcementText: string
  announcementAfterText: string
  deliveryCutoff: string
  snowEnabled: boolean
  giftSectionTitle: string
  giftCollectionId: string
}

function toFormState(row: SeasonalThemeRow | null): FormState {
  return {
    mode: row?.mode ?? 'default',
    scheduleStart: toManilaInput(row?.schedule_start ?? null),
    scheduleEnd: toManilaInput(row?.schedule_end ?? null),
    announcementEnabled: row?.announcement_enabled ?? true,
    announcementText: row?.announcement_text ?? DEFAULT_ANNOUNCEMENT,
    announcementAfterText:
      row?.announcement_after_text ?? DEFAULT_ANNOUNCEMENT_AFTER,
    deliveryCutoff: toManilaDateInput(row?.delivery_cutoff ?? null),
    snowEnabled: row?.snow_enabled ?? false,
    giftSectionTitle: row?.gift_section_title ?? 'Christmas picks',
    giftCollectionId: row?.gift_collection_id ?? '',
  }
}

const MODE_OPTIONS: {
  value: SeasonalThemeMode
  label: string
  help: string
}[] = [
  {
    value: 'scheduled',
    label: 'Christmas on a schedule',
    help: 'Turns on and off by itself between the dates below.',
  },
  {
    value: 'christmas',
    label: 'Christmas (on now)',
    help: 'On until you switch it back.',
  },
  { value: 'default', label: 'Default', help: 'The normal Spades look.' },
]

function ThemeSettingsPage() {
  const { settings, collections } = Route.useLoaderData()
  const router = useRouter()
  const [form, setForm] = useState<FormState>(() => toFormState(settings))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [savedAt, setSavedAt] = useState<number | null>(null)
  // "Right now" status is computed after mount (admin clock), so server
  // and browser render the same thing first.
  const [nowMs, setNowMs] = useState<number | null>(null)
  useEffect(() => setNowMs(Date.now()), [savedAt])

  function update(patch: Partial<FormState>) {
    setForm((prev) => ({ ...prev, ...patch }))
    setSavedAt(null)
  }

  const startIso = fromManilaInput(form.scheduleStart)
  const endIso = fromManilaInput(form.scheduleEnd, true)
  const cutoffIso = form.deliveryCutoff
    ? `${form.deliveryCutoff}T23:59:59+08:00`
    : null
  const liveTheme =
    nowMs == null
      ? null
      : resolveActiveTheme(
          {
            mode: settings?.mode ?? 'default',
            startMs: settings?.schedule_start
              ? Date.parse(settings.schedule_start)
              : null,
            endMs: settings?.schedule_end
              ? Date.parse(settings.schedule_end)
              : null,
          },
          nowMs,
        )
  const cutoffLabel = cutoffIso
    ? formatCutoffLabel(Date.parse(cutoffIso))
    : null

  async function handleSave(event: React.FormEvent) {
    event.preventDefault()
    setError(null)
    setSaving(true)
    try {
      await setSeasonalTheme({
        data: {
          brand: BRAND,
          mode: form.mode,
          scheduleStart: startIso,
          scheduleEnd: endIso,
          announcementEnabled: form.announcementEnabled,
          announcementText: form.announcementText,
          announcementAfterText: form.announcementAfterText,
          deliveryCutoff: cutoffIso,
          snowEnabled: form.snowEnabled,
          giftSectionTitle: form.giftSectionTitle,
          giftCollectionId: form.giftCollectionId || null,
        },
      })
      await router.invalidate()
      setSavedAt(Date.now())
    } catch (err) {
      setError(getErrorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader
        title="Theme"
        subtitle="Online Store → Theme · Spades storefront only. Changes show on the site within about 5 minutes — no redeploy needed."
        action={
          <Link to="/admin/storefront" className={buttonSecondaryClassName}>
            Back to Storefront
          </Link>
        }
      />

      <form onSubmit={handleSave} className="flex flex-col gap-5">
        <Card className="p-5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm font-semibold text-neutral-900">
              Active theme
            </p>
            {liveTheme && (
              <Badge tone={liveTheme === 'christmas' ? 'success' : 'neutral'}>
                {liveTheme === 'christmas'
                  ? 'Right now: Christmas is showing'
                  : 'Right now: Default is showing'}
              </Badge>
            )}
          </div>
          <div className="flex flex-col gap-2">
            {MODE_OPTIONS.map((option) => (
              <label
                key={option.value}
                className={`flex cursor-pointer items-start gap-3 rounded-lg border p-3 ${
                  form.mode === option.value
                    ? 'border-neutral-900 bg-neutral-50'
                    : 'border-neutral-200'
                }`}
              >
                <input
                  type="radio"
                  name="mode"
                  value={option.value}
                  checked={form.mode === option.value}
                  onChange={() => update({ mode: option.value })}
                  className="mt-1"
                />
                <span>
                  <span className="block text-sm font-medium text-neutral-900">
                    {option.label}
                  </span>
                  <span className="block text-xs text-neutral-500">
                    {option.help}
                  </span>
                </span>
              </label>
            ))}
          </div>

          <div
            className={`mt-4 grid gap-3 sm:grid-cols-2 ${form.mode === 'scheduled' ? '' : 'opacity-50'}`}
          >
            <label className={labelClassName}>
              Starts (Manila time)
              <input
                type="datetime-local"
                value={form.scheduleStart}
                onChange={(e) => update({ scheduleStart: e.target.value })}
                className={inputClassName}
              />
            </label>
            <label className={labelClassName}>
              Ends (Manila time)
              <input
                type="datetime-local"
                value={form.scheduleEnd}
                onChange={(e) => update({ scheduleEnd: e.target.value })}
                className={inputClassName}
              />
            </label>
          </div>
          <p className="mt-2 text-xs text-neutral-500">
            After the end time the site goes back to Default by itself.
          </p>
          <div className="mt-3 flex flex-wrap gap-2 text-xs">
            <a
              href={getBrandPreviewUrl(BRAND, '/?theme_preview=christmas')}
              target="_blank"
              rel="noreferrer"
              className="font-medium text-neutral-900 underline"
            >
              Preview Christmas on the site
            </a>
            <span className="text-neutral-400">·</span>
            <a
              href={getBrandPreviewUrl(BRAND, '/?theme_preview=off')}
              target="_blank"
              rel="noreferrer"
              className="font-medium text-neutral-900 underline"
            >
              Stop previewing
            </a>
            <span className="text-neutral-500">
              (preview only changes your own browser tab)
            </span>
          </div>
        </Card>

        <Card className="p-5">
          <label className="flex items-center gap-2 text-sm font-semibold text-neutral-900">
            <input
              type="checkbox"
              checked={form.announcementEnabled}
              onChange={(e) =>
                update({ announcementEnabled: e.target.checked })
              }
            />
            Christmas announcement bar
          </label>
          <p className="mt-1 mb-3 text-xs text-neutral-500">
            Replaces the top promo bar while Christmas is showing. Write{' '}
            <code className="rounded bg-neutral-100 px-1">{'{date}'}</code>{' '}
            where the cutoff date should go (it shows in bold).
          </p>
          <div className="flex flex-col gap-3">
            <label className={labelClassName}>
              Delivery cutoff date (Manila)
              <input
                type="date"
                value={form.deliveryCutoff}
                onChange={(e) => update({ deliveryCutoff: e.target.value })}
                className={`${inputClassName} max-w-xs`}
              />
            </label>
            <label className={labelClassName}>
              Text until the cutoff
              <input
                value={form.announcementText}
                maxLength={200}
                onChange={(e) => update({ announcementText: e.target.value })}
                className={inputClassName}
              />
            </label>
            <label className={labelClassName}>
              Text after the cutoff (switches by itself)
              <input
                value={form.announcementAfterText}
                maxLength={200}
                onChange={(e) =>
                  update({ announcementAfterText: e.target.value })
                }
                className={inputClassName}
              />
            </label>
            <div className="flex flex-col gap-1">
              <AnnouncementPreview
                text={form.announcementText}
                date={cutoffLabel}
              />
              {cutoffLabel && (
                <AnnouncementPreview
                  text={form.announcementAfterText}
                  date={cutoffLabel}
                />
              )}
            </div>
          </div>
        </Card>

        <Card className="p-5">
          <p className="text-sm font-semibold text-neutral-900">
            Gift section (home page)
          </p>
          <p className="mt-1 mb-3 text-xs text-neutral-500">
            A small link under the top banner while Christmas is showing. Hidden
            if no collection is picked.
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className={labelClassName}>
              Title
              <input
                value={form.giftSectionTitle}
                maxLength={60}
                onChange={(e) => update({ giftSectionTitle: e.target.value })}
                className={inputClassName}
              />
            </label>
            <label className={labelClassName}>
              Links to collection
              <select
                value={form.giftCollectionId}
                onChange={(e) => update({ giftCollectionId: e.target.value })}
                className={inputClassName}
              >
                <option value="">— None —</option>
                {collections.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                    {c.isActive ? '' : ' (hidden)'}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </Card>

        <Card className="p-5">
          <label className="flex items-center gap-2 text-sm font-semibold text-neutral-900">
            <input
              type="checkbox"
              checked={form.snowEnabled}
              onChange={(e) => update({ snowEnabled: e.target.checked })}
            />
            Falling snow on the home page banner
          </label>
          <p className="mt-1 text-xs text-neutral-500">
            Light, no images. Never shows on phones or for people who turn off
            animations on their device.
          </p>
        </Card>

        {error && <p className="text-sm text-red-600">{error}</p>}
        <div className="flex items-center gap-3">
          <button
            type="submit"
            disabled={saving}
            className={buttonPrimaryClassName}
          >
            {saving ? 'Saving…' : 'Save theme'}
          </button>
          {savedAt && (
            <span className="text-sm text-green-700">
              Saved. The site updates within about 5 minutes.
            </span>
          )}
        </div>
      </form>
    </div>
  )
}

function AnnouncementPreview({
  text,
  date,
}: {
  text: string
  date: string | null
}) {
  const parts = splitOnDatePlaceholder(text)
  return (
    <div className="rounded-md bg-[#c8102e] px-3 py-2 text-center text-xs font-semibold tracking-wider text-white">
      {parts.map((part, index) => (
        <span key={index}>
          {part}
          {index < parts.length - 1 && <strong>{date ?? '{date}'}</strong>}
        </span>
      ))}
    </div>
  )
}
