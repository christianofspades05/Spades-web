import { useState } from 'react'
import { BadgeCheck, RotateCw, Star } from 'lucide-react'
import type { CommunityFitWithProducts } from '#/server/admin/community-fits'
import type { FitRewardSettings } from '#/server/admin/community-fit-moderation'
import {
  BODY_TYPE_LABELS,
  FIT_FEEDBACK_LABELS,
  FIT_REJECT_REASONS,
  FIT_REJECT_REASON_LABELS,
  formatHeight,
} from '#/lib/validation/community-fit-upload'
import { Card } from '#/components/admin/Card'
import { Badge } from '#/components/admin/Badge'
import { ProductPicker } from '#/components/admin/ProductPicker'
import {
  buttonDangerClassName,
  buttonPrimaryClassName,
  buttonSecondaryClassName,
  inputClassName,
  labelClassName,
} from '#/components/admin/ui'

export type RejectReason = (typeof FIT_REJECT_REASONS)[number]

/** "5'7" · Athletic · 65kg · Wearing L · True to size" */
export function uploadFitInfo(fit: CommunityFitWithProducts): string {
  return [
    fit.height_cm ? formatHeight(fit.height_cm) : null,
    fit.body_type ? BODY_TYPE_LABELS[fit.body_type] : null,
    fit.weight_kg ? `${fit.weight_kg}kg` : null,
    fit.size_worn ? `Wearing ${fit.size_worn}` : null,
    fit.fit_feedback ? FIT_FEEDBACK_LABELS[fit.fit_feedback] : null,
  ]
    .filter(Boolean)
    .join(' · ')
}

function rejectReasonLabel(reason: string): string {
  return (FIT_REJECT_REASONS as readonly string[]).includes(reason)
    ? FIT_REJECT_REASON_LABELS[reason as RejectReason]
    : reason
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleString('en-PH', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

/** One customer upload awaiting review (Pending tab) or already rejected
 *  (Rejected tab, with "Approve anyway"). */
export function UploadReviewCard({
  fit,
  busy,
  selected,
  onSelect,
  onApprove,
  onReject,
  onFeature,
  onRotate,
  onSetProducts,
}: {
  fit: CommunityFitWithProducts
  busy: boolean
  selected?: boolean
  onSelect?: (selected: boolean) => void
  onApprove: () => void
  onReject?: (reason: RejectReason, notify: boolean) => void
  onFeature: () => void
  onRotate: () => void
  onSetProducts: (productIds: string[]) => Promise<void>
}) {
  const [photo, setPhoto] = useState(0)
  const [rejecting, setRejecting] = useState(false)
  const [reason, setReason] = useState<RejectReason>('blurry')
  const [notify, setNotify] = useState(true)
  const [tagging, setTagging] = useState(false)
  const productIds = fit.products.map((p) => p.id)
  const info = uploadFitInfo(fit)

  return (
    <Card className="p-4">
      <div className="flex flex-col gap-4 sm:flex-row">
        <div className="flex shrink-0 gap-3">
          {onSelect && (
            <input
              type="checkbox"
              aria-label="Select for bulk approve"
              checked={selected}
              onChange={(e) => onSelect(e.target.checked)}
              className="mt-1 size-4"
            />
          )}
          <div>
            <a
              href={fit.displayImages[photo]}
              target="_blank"
              rel="noopener noreferrer"
            >
              <img
                src={fit.displayImages[photo]}
                alt=""
                className="h-48 w-36 rounded-md border border-neutral-200 object-cover"
              />
            </a>
            {fit.displayImages.length > 1 && (
              <div className="mt-1.5 flex gap-1">
                {fit.displayImages.map((src, i) => (
                  <button
                    key={src}
                    type="button"
                    onClick={() => setPhoto(i)}
                    className={`size-10 overflow-hidden rounded border-2 ${i === photo ? 'border-neutral-900' : 'border-transparent opacity-60'}`}
                  >
                    <img
                      src={src}
                      alt=""
                      className="h-full w-full object-cover"
                    />
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="min-w-0 flex-1 space-y-1.5 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold text-neutral-900">
              {fit.handle ? `@${fit.handle}` : fit.uploader_name || 'No name'}
            </span>
            {fit.verified_buyer && (
              <span className="inline-flex items-center gap-0.5 rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-semibold text-emerald-700">
                <BadgeCheck size={12} /> Verified buyer
              </span>
            )}
            {fit.featured && <Badge tone="warning">featured</Badge>}
            {fit.status === 'rejected' && fit.rejected_reason && (
              <Badge tone="critical">
                rejected: {rejectReasonLabel(fit.rejected_reason)}
              </Badge>
            )}
          </div>
          <p className="text-neutral-700">
            <span className="text-neutral-500">Product: </span>
            {fit.products.length === 0
              ? 'none'
              : fit.products.map((p) => p.name).join(', ')}
          </p>
          {info && <p className="text-neutral-700">{info}</p>}
          {fit.caption && (
            <p className="text-neutral-700 italic">“{fit.caption}”</p>
          )}
          <p className="text-xs text-neutral-500">
            {fit.uploader_name && `${fit.uploader_name} · `}
            {fit.uploader_email} · {formatDate(fit.created_at)}
          </p>

          <div className="flex flex-wrap gap-2 pt-2">
            <button
              type="button"
              disabled={busy}
              onClick={onApprove}
              className={buttonPrimaryClassName}
            >
              {fit.status === 'rejected' ? 'Approve anyway' : 'Approve'}
            </button>
            {onReject && (
              <button
                type="button"
                disabled={busy}
                onClick={() => setRejecting((v) => !v)}
                className={buttonDangerClassName}
              >
                Reject
              </button>
            )}
            <button
              type="button"
              disabled={busy}
              onClick={onFeature}
              className={buttonSecondaryClassName}
            >
              <Star size={14} className="mr-1 inline" />
              {fit.featured ? 'Unfeature' : 'Feature'}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={onRotate}
              className={buttonSecondaryClassName}
            >
              <RotateCw size={14} className="mr-1 inline" />
              Rotate
            </button>
            <button
              type="button"
              onClick={() => setTagging((v) => !v)}
              className={buttonSecondaryClassName}
            >
              {tagging ? 'Done tagging' : 'Tag more products'}
            </button>
          </div>

          {rejecting && onReject && (
            <div className="mt-2 space-y-2 rounded-md border border-neutral-200 p-3">
              <label className={labelClassName}>Reason</label>
              <select
                value={reason}
                onChange={(e) => setReason(e.target.value as RejectReason)}
                className={`${inputClassName} w-full`}
              >
                {FIT_REJECT_REASONS.map((r) => (
                  <option key={r} value={r}>
                    {FIT_REJECT_REASON_LABELS[r]}
                  </option>
                ))}
              </select>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={notify}
                  onChange={(e) => setNotify(e.target.checked)}
                />
                Send them a polite email with the reason
              </label>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  onReject(reason, notify)
                  setRejecting(false)
                }}
                className={buttonDangerClassName}
              >
                Confirm reject
              </button>
            </div>
          )}

          {tagging && (
            <div className="mt-2 border-t border-neutral-100 pt-3">
              <ProductPicker
                selected={fit.products}
                onAdd={(product) =>
                  void onSetProducts([...productIds, product.id])
                }
                onRemove={(productId) =>
                  void onSetProducts(
                    productIds.filter((id) => id !== productId),
                  )
                }
              />
            </div>
          )}
        </div>
      </div>
    </Card>
  )
}

/** ₱ voucher sent with "Your fit is live!" — amount, min spend, validity,
 *  or off entirely. */
export function RewardSettingsCard({
  settings,
  busy,
  onSave,
}: {
  settings: FitRewardSettings
  busy: boolean
  onSave: (next: {
    enabled: boolean
    amountPesos: number
    minSpendPesos: number
    validDays: number
  }) => void
}) {
  const [enabled, setEnabled] = useState(settings.enabled)
  const [amount, setAmount] = useState(String(settings.amountCents / 100))
  const [minSpend, setMinSpend] = useState(String(settings.minSpendCents / 100))
  const [days, setDays] = useState(String(settings.validDays))

  return (
    <Card className="p-4">
      <h3 className="text-sm font-semibold text-neutral-900">
        Approval reward
      </h3>
      <p className="mt-1 text-xs text-neutral-500">
        When you approve a customer’s photo, they get a “Your fit is live!”
        email. With the reward on, it includes a single-use voucher code.
      </p>
      <div className="mt-3 flex flex-wrap items-end gap-3">
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => setEnabled(e.target.checked)}
          />
          Send a voucher
        </label>
        <div>
          <label className={labelClassName}>Amount (₱)</label>
          <input
            inputMode="numeric"
            value={amount}
            onChange={(e) => setAmount(e.target.value.replace(/\D/g, ''))}
            className={`${inputClassName} w-24`}
          />
        </div>
        <div>
          <label className={labelClassName}>Min. spend (₱)</label>
          <input
            inputMode="numeric"
            value={minSpend}
            onChange={(e) => setMinSpend(e.target.value.replace(/\D/g, ''))}
            className={`${inputClassName} w-28`}
          />
        </div>
        <div>
          <label className={labelClassName}>Valid for (days)</label>
          <input
            inputMode="numeric"
            value={days}
            onChange={(e) => setDays(e.target.value.replace(/\D/g, ''))}
            className={`${inputClassName} w-20`}
          />
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={() =>
            onSave({
              enabled,
              amountPesos: Number(amount) || 0,
              minSpendPesos: Number(minSpend) || 0,
              validDays: Number(days) || 0,
            })
          }
          className={buttonSecondaryClassName}
        >
          Save
        </button>
      </div>
    </Card>
  )
}
