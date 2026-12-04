import { useEffect, useRef, useState } from 'react'
import { Link } from '@tanstack/react-router'
import {
  BadgeCheck,
  Camera,
  ChevronLeft,
  ChevronRight,
  ImagePlus,
  ShoppingBag,
  X,
} from 'lucide-react'
import { optimizedImageUrl } from '#/lib/utils/image-optimize'
import { getErrorMessage } from '#/lib/utils/errors'
import { getSupabaseBrowserClient } from '#/lib/supabase/client'
import { recordVisit } from '#/server/analytics/track'
import { getOrCreateVisitorId } from '#/lib/analytics/visitor-id'
import {
  createFitUploadUrls,
  submitFitUpload,
} from '#/server/storefront/fit-uploads'
import { fitSummary } from '#/lib/storefront/product-fits'
import type { ProductFit } from '#/lib/storefront/product-fits'
import {
  BODY_TYPES,
  BODY_TYPE_LABELS,
  FIT_CAPTION_MAX,
  FIT_FEEDBACK,
  FIT_FEEDBACK_LABELS,
  FIT_UPLOAD_ACCEPT,
  FIT_UPLOAD_MAX_BYTES,
  FIT_UPLOAD_MAX_PHOTOS,
  SIZES_WORN,
  feetInchesToCm,
  formatHeight,
  submitFitUploadSchema,
} from '#/lib/validation/community-fit-upload'
import type { EventType } from '#/lib/validation/analytics'

// Both in vercel.json's images.sizes.
const CARD_IMAGE_WIDTH = 640
const VIEWER_IMAGE_WIDTH = 1200
const UPLOAD_BUCKET = 'community-fit-uploads'

interface GalleryContext {
  productId: string
  brand: string
  path: string
}

function track(
  ctx: GalleryContext,
  eventType: EventType,
  metadata: Record<string, unknown> = {},
) {
  void recordVisit({
    data: {
      visitorId: getOrCreateVisitorId(),
      path: ctx.path,
      eventType,
      productId: ctx.productId,
      metadata,
      brand: ctx.brand,
    },
  }).catch(() => {})
}

function displayName(fit: ProductFit): string {
  if (fit.handle) return `@${fit.handle}`
  return fit.firstName ?? 'Spades customer'
}

/** "5'7" · Athletic · Wearing L" */
function fitDetails(fit: ProductFit): string {
  return [
    fit.heightCm ? formatHeight(fit.heightCm) : null,
    fit.bodyType ? BODY_TYPE_LABELS[fit.bodyType] : null,
    fit.sizeWorn ? `Wearing ${fit.sizeWorn}` : null,
  ]
    .filter(Boolean)
    .join(' · ')
}

/**
 * "How Others Are Wearing It" — real people wearing this product, from
 * approved customer uploads, Community Fits tagged with it, and review
 * photos. `layout="strip"` is the compact carousel under Add to cart on
 * mobile; `layout="section"` is the full-width desktop section lower down.
 */
export function ProductFitsGallery({
  fits,
  productId,
  productName,
  brand,
  path,
  layout,
  onShopSize,
  openUploadOnMount = false,
}: {
  fits: ProductFit[]
  productId: string
  productName: string
  brand: string
  path: string
  layout: 'strip' | 'section'
  onShopSize: (size: string) => void
  openUploadOnMount?: boolean
}) {
  const ctx: GalleryContext = { productId, brand, path }
  const [viewerIndex, setViewerIndex] = useState<number | null>(null)
  const [uploadOpen, setUploadOpen] = useState(false)
  const rootRef = useRef<HTMLElement>(null)
  const summary = fitSummary(fits)

  // ugc_view once, when the gallery actually scrolls into view (the hidden
  // mobile/desktop twin never intersects, so it never fires).
  useEffect(() => {
    const el = rootRef.current
    if (!el || !('IntersectionObserver' in window)) return
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting && el.offsetParent !== null) {
          track(ctx, 'ugc_view', { count: fits.length, layout })
          observer.disconnect()
        }
      },
      { threshold: 0.3 },
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [productId])

  useEffect(() => {
    if (openUploadOnMount && rootRef.current?.offsetParent !== null) {
      openUpload()
    }
  }, [openUploadOnMount])

  function openUpload() {
    setUploadOpen(true)
    track(ctx, 'ugc_upload_open', { layout })
  }

  const isStrip = layout === 'strip'

  return (
    <section
      ref={rootRef}
      aria-labelledby={`fits-heading-${layout}`}
      className={isStrip ? 'mt-8' : 'mt-20'}
    >
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2
            id={`fits-heading-${layout}`}
            className={
              isStrip
                ? 'text-base font-bold'
                : 'text-sm font-bold uppercase tracking-[0.2em]'
            }
          >
            How Others Are Wearing It
          </h2>
          {summary && (
            <p className="mt-1 text-sm text-neutral-600 dark:text-neutral-400">
              Most people say:{' '}
              <span className="font-semibold text-neutral-900 dark:text-white">
                {FIT_FEEDBACK_LABELS[summary.feedback]} ({summary.percent}%)
              </span>
            </p>
          )}
        </div>
        {fits.length > 0 && (
          <button
            type="button"
            onClick={openUpload}
            className="inline-flex items-center gap-1.5 rounded-full border border-neutral-300 px-3.5 py-1.5 text-sm font-semibold hover:border-neutral-900 dark:border-neutral-700 dark:hover:border-white"
          >
            <Camera size={15} aria-hidden />
            Upload your fit
          </button>
        )}
      </div>

      {fits.length === 0 ? (
        <div className="mt-4 rounded-xl border border-dashed border-neutral-300 p-6 text-center dark:border-neutral-700">
          <p className="font-semibold">Be the first to show your fit</p>
          <p className="mt-1 text-sm text-neutral-600 dark:text-neutral-400">
            Got this? Share a photo to help others pick their size.
          </p>
          <button
            type="button"
            onClick={openUpload}
            className="mt-4 inline-flex items-center gap-1.5 rounded-full bg-neutral-950 px-4 py-2 text-sm font-semibold text-white hover:bg-neutral-800 dark:bg-white dark:text-neutral-950 dark:hover:bg-neutral-200"
          >
            <Camera size={15} aria-hidden />
            Upload your fit
          </button>
        </div>
      ) : (
        <div
          className={`mt-4 flex snap-x snap-mandatory gap-3 overflow-x-auto overscroll-x-contain pb-2 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden ${isStrip ? '-mx-6 scroll-px-6 px-6' : ''}`}
        >
          {fits.map((fit, index) => (
            <FitCard
              key={fit.id}
              fit={fit}
              widthClassName={
                isStrip ? 'w-[44%]' : 'w-[calc((100%-3*0.75rem)/4)]'
              }
              onOpen={() => setViewerIndex(index)}
            />
          ))}
        </div>
      )}

      {viewerIndex !== null && fits[viewerIndex] && (
        <FitViewer
          fits={fits}
          index={viewerIndex}
          onChange={setViewerIndex}
          onClose={() => setViewerIndex(null)}
          onShopSize={(size) => {
            track(ctx, 'ugc_shop_this_size', { size })
            setViewerIndex(null)
            onShopSize(size)
          }}
        />
      )}

      {uploadOpen && (
        <FitUploadModal
          productId={productId}
          productName={productName}
          onClose={() => setUploadOpen(false)}
          onSubmitted={() => track(ctx, 'ugc_upload_submit', { layout })}
        />
      )}
    </section>
  )
}

function FitBadges({ fit }: { fit: ProductFit }) {
  if (!fit.fitFeedback && !fit.verifiedBuyer) return null
  return (
    <div className="flex flex-wrap gap-1">
      {fit.fitFeedback && (
        <span className="rounded-full bg-neutral-100 px-2 py-0.5 text-[11px] font-semibold text-neutral-800 dark:bg-neutral-800 dark:text-neutral-200">
          {FIT_FEEDBACK_LABELS[fit.fitFeedback]}
        </span>
      )}
      {fit.verifiedBuyer && (
        <span className="inline-flex items-center gap-0.5 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-400">
          <BadgeCheck size={12} aria-hidden />
          Verified buyer
        </span>
      )}
    </div>
  )
}

function ShopTheLook({ fit }: { fit: ProductFit }) {
  if (fit.otherProducts.length === 0) return null
  return (
    <div className="flex flex-wrap gap-1.5">
      {fit.otherProducts.map((product) => (
        <Link
          key={product.id}
          to="/products/$slug"
          params={{ slug: product.slug }}
          preload={false}
          className="inline-flex max-w-full items-center gap-1 rounded-full border border-neutral-300 px-2 py-0.5 text-[11px] font-medium hover:border-neutral-900 dark:border-neutral-700 dark:hover:border-white"
        >
          <ShoppingBag size={11} className="shrink-0" aria-hidden />
          <span className="truncate">{product.name}</span>
        </Link>
      ))}
    </div>
  )
}

function FitCard({
  fit,
  widthClassName,
  onOpen,
}: {
  fit: ProductFit
  widthClassName: string
  onOpen: () => void
}) {
  const details = fitDetails(fit)
  return (
    <div className={`${widthClassName} shrink-0 snap-start`}>
      <button
        type="button"
        onClick={onOpen}
        aria-label={`View ${displayName(fit)}'s photo`}
        className="group relative block w-full cursor-zoom-in overflow-hidden rounded-xl bg-neutral-100 dark:bg-neutral-900"
      >
        <div className="aspect-[4/5]">
          <img
            src={optimizedImageUrl(fit.images[0], CARD_IMAGE_WIDTH)}
            alt={`${displayName(fit)} wearing it`}
            loading="lazy"
            draggable={false}
            className="h-full w-full object-cover transition duration-300 group-hover:scale-105"
          />
        </div>
        {fit.images.length > 1 && (
          <span className="absolute top-2 right-2 rounded-full bg-black/60 px-1.5 py-0.5 text-[10px] font-semibold text-white">
            1/{fit.images.length}
          </span>
        )}
      </button>
      <div className="mt-2 space-y-1.5">
        <p className="truncate text-sm font-semibold">{displayName(fit)}</p>
        {details && (
          <p className="truncate text-xs text-neutral-600 dark:text-neutral-400">
            {details}
          </p>
        )}
        <FitBadges fit={fit} />
        <ShopTheLook fit={fit} />
      </div>
    </div>
  )
}

/** Full-screen viewer: swipe/arrow between people, tap thumbnails for their
 *  other photos, and "Shop this size" picks their size on the product. */
function FitViewer({
  fits,
  index,
  onChange,
  onClose,
  onShopSize,
}: {
  fits: ProductFit[]
  index: number
  onChange: (index: number) => void
  onClose: () => void
  onShopSize: (size: string) => void
}) {
  const fit = fits[index]
  const [photo, setPhoto] = useState(0)
  const touchStartX = useRef<number | null>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const hasPrev = index > 0
  const hasNext = index < fits.length - 1
  const details = fitDetails(fit)

  useEffect(() => setPhoto(0), [index])

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose()
      else if (e.key === 'ArrowLeft' && hasPrev) onChange(index - 1)
      else if (e.key === 'ArrowRight' && hasNext) onChange(index + 1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [index, hasPrev, hasNext, onChange, onClose])

  useEffect(() => {
    const previous = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    closeRef.current?.focus()
    return () => {
      document.body.style.overflow = previous
    }
  }, [])

  const navClassName =
    'absolute top-1/2 z-10 hidden -translate-y-1/2 items-center justify-center rounded-full bg-white/15 p-2 text-white transition hover:bg-white/30 sm:flex'

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Photo by ${displayName(fit)}`}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
      onTouchStart={(e) => {
        touchStartX.current = e.touches.length > 0 ? e.touches[0].clientX : null
      }}
      onTouchEnd={(e) => {
        const start = touchStartX.current
        touchStartX.current = null
        if (start === null || e.changedTouches.length === 0) return
        const delta = e.changedTouches[0].clientX - start
        if (delta < -50 && hasNext) onChange(index + 1)
        else if (delta > 50 && hasPrev) onChange(index - 1)
      }}
      className="fixed inset-0 z-50 flex flex-col items-center justify-center overflow-y-auto bg-black/95 p-4 text-white"
    >
      <button
        ref={closeRef}
        type="button"
        aria-label="Close"
        onClick={onClose}
        className="absolute top-3 right-3 z-10 rounded-full bg-white/15 p-2 transition hover:bg-white/30"
      >
        <X size={22} />
      </button>
      {hasPrev && (
        <button
          type="button"
          aria-label="Previous person"
          onClick={() => onChange(index - 1)}
          className={`${navClassName} left-4`}
        >
          <ChevronLeft size={24} />
        </button>
      )}
      {hasNext && (
        <button
          type="button"
          aria-label="Next person"
          onClick={() => onChange(index + 1)}
          className={`${navClassName} right-4`}
        >
          <ChevronRight size={24} />
        </button>
      )}

      <img
        key={`${fit.id}-${photo}`}
        src={optimizedImageUrl(fit.images[photo], VIEWER_IMAGE_WIDTH)}
        alt={`${displayName(fit)} wearing it`}
        className="max-h-[62vh] max-w-full rounded-md object-contain"
      />
      {fit.images.length > 1 && (
        <div className="mt-3 flex gap-2">
          {fit.images.map((src, i) => (
            <button
              key={src}
              type="button"
              aria-label={`Photo ${i + 1}`}
              onClick={() => setPhoto(i)}
              className={`size-12 overflow-hidden rounded-md border-2 ${i === photo ? 'border-white' : 'border-transparent opacity-60'}`}
            >
              <img
                src={optimizedImageUrl(src, 128)}
                alt=""
                className="h-full w-full object-cover"
              />
            </button>
          ))}
        </div>
      )}

      <div className="mt-4 flex w-full max-w-md flex-col items-center gap-2 text-center">
        {fit.instagramUrl && fit.handle ? (
          <a
            href={fit.instagramUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="text-sm font-semibold hover:underline"
          >
            @{fit.handle}
          </a>
        ) : (
          <p className="text-sm font-semibold">{displayName(fit)}</p>
        )}
        {details && <p className="text-sm text-neutral-300">{details}</p>}
        <FitBadges fit={fit} />
        {fit.caption && (
          <p className="text-sm text-neutral-300">“{fit.caption}”</p>
        )}
        {fit.sizeWorn && (
          <button
            type="button"
            onClick={() => onShopSize(fit.sizeWorn!)}
            className="mt-1 inline-flex items-center gap-1.5 rounded-full bg-white px-4 py-2 text-sm font-semibold text-neutral-950 hover:bg-neutral-200"
          >
            <ShoppingBag size={15} aria-hidden />
            Shop this size ({fit.sizeWorn})
          </button>
        )}
        {fit.otherProducts.length > 0 && (
          <div className="mt-1 flex flex-wrap justify-center gap-2">
            {fit.otherProducts.map((product) => (
              <Link
                key={product.id}
                to="/products/$slug"
                params={{ slug: product.slug }}
                preload={false}
                className="rounded-full border border-white/30 px-3 py-1 text-xs font-semibold hover:border-white"
              >
                Shop the look: {product.name}
              </Link>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

/** Re-encodes a picked photo to JPEG in the browser (this is also what
 *  turns an iPhone HEIC into something every browser can show). The
 *  server re-processes it again anyway (resize, WebP, metadata stripped). */
async function prepareFitPhoto(file: File): Promise<File> {
  if (file.size > FIT_UPLOAD_MAX_BYTES) {
    throw new Error('Each photo must be 10MB or smaller.')
  }
  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file)
  } catch {
    throw new Error(
      /hei[cf]/i.test(file.type) || /\.hei[cf]$/i.test(file.name)
        ? 'This browser can’t open HEIC photos — please pick a JPG or PNG (or upload from your iPhone directly).'
        : 'We couldn’t open that photo — please pick a JPG or PNG.',
    )
  }
  const scale = Math.min(1, 2400 / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(bitmap.width * scale)
  canvas.height = Math.round(bitmap.height * scale)
  const ctx2d = canvas.getContext('2d')
  if (!ctx2d) throw new Error('We couldn’t open that photo.')
  ctx2d.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  bitmap.close()
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, 'image/jpeg', 0.9),
  )
  if (!blob) throw new Error('We couldn’t open that photo.')
  return new File([blob], 'fit.jpg', { type: 'image/jpeg' })
}

const chipClassName = (selected: boolean) =>
  `rounded-full border px-3.5 py-1.5 text-sm font-medium transition ${
    selected
      ? 'border-neutral-950 bg-neutral-950 text-white dark:border-white dark:bg-white dark:text-neutral-950'
      : 'border-neutral-300 hover:border-neutral-900 dark:border-neutral-700 dark:hover:border-white'
  }`
const fieldClassName =
  'w-full rounded-lg border border-neutral-300 bg-transparent px-3 py-2 text-sm outline-none focus:border-neutral-900 dark:border-neutral-700 dark:focus:border-white'
const labelClassName = 'mb-1.5 block text-sm font-semibold'

function FitUploadModal({
  productId,
  productName,
  onClose,
  onSubmitted,
}: {
  productId: string
  productName: string
  onClose: () => void
  onSubmitted: () => void
}) {
  const [photos, setPhotos] = useState<{ file: File; preview: string }[]>([])
  const [sizeWorn, setSizeWorn] = useState<string>('')
  const [fitFeedback, setFitFeedback] = useState<string>('')
  const [feet, setFeet] = useState('')
  const [inches, setInches] = useState('')
  const [bodyType, setBodyType] = useState<string>('')
  const [weightKg, setWeightKg] = useState('')
  const [name, setName] = useState('')
  const [handle, setHandle] = useState('')
  const [email, setEmail] = useState('')
  const [caption, setCaption] = useState('')
  const [consent, setConsent] = useState(false)
  const [website, setWebsite] = useState('')
  const [preparing, setPreparing] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState(false)

  useEffect(() => {
    const previous = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => {
      document.body.style.overflow = previous
      window.removeEventListener('keydown', onKey)
    }
  }, [onClose])

  useEffect(
    () => () => photos.forEach((p) => URL.revokeObjectURL(p.preview)),
    [],
  )

  async function addPhotos(files: FileList | null) {
    if (!files || files.length === 0) return
    setError(null)
    const room = FIT_UPLOAD_MAX_PHOTOS - photos.length
    const picked = Array.from(files).slice(0, room)
    setPreparing(true)
    try {
      const prepared: { file: File; preview: string }[] = []
      for (const file of picked) {
        const ready = await prepareFitPhoto(file)
        prepared.push({ file: ready, preview: URL.createObjectURL(ready) })
      }
      setPhotos((prev) => [...prev, ...prepared])
      if (files.length > room) {
        setError(
          `Up to ${FIT_UPLOAD_MAX_PHOTOS} photos — extra ones were skipped.`,
        )
      }
    } catch (err) {
      setError(getErrorMessage(err))
    } finally {
      setPreparing(false)
    }
  }

  async function handleSubmit() {
    setError(null)
    const heightCm =
      feet === '' ? NaN : feetInchesToCm(Number(feet), Number(inches || 0))
    const input = {
      productId,
      // Placeholder paths just for the up-front check; real ones come from
      // the server below.
      paths: photos.map(() => 'raw/00000000-0000-0000-0000-000000000000.jpg'),
      sizeWorn,
      fitFeedback,
      heightCm,
      bodyType: bodyType || undefined,
      weightKg: weightKg ? Number(weightKg) : undefined,
      name: name || undefined,
      handle: handle || undefined,
      email,
      caption: caption || undefined,
      consent,
      website: website || undefined,
    }
    const parsed = submitFitUploadSchema.safeParse(input)
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? 'Check the form')
      return
    }

    setSubmitting(true)
    try {
      const { uploads } = await createFitUploadUrls({
        data: {
          productId,
          files: photos.map((p) => ({
            name: p.file.name,
            type: 'image/jpeg' as const,
            size: p.file.size,
          })),
        },
      })
      const storage = getSupabaseBrowserClient().storage.from(UPLOAD_BUCKET)
      await Promise.all(
        uploads.map(async (u, i) => {
          const { error: uploadError } = await storage.uploadToSignedUrl(
            u.path,
            u.token,
            photos[i].file,
            { contentType: 'image/jpeg' },
          )
          if (uploadError) throw uploadError
        }),
      )
      await submitFitUpload({
        data: { ...parsed.data, paths: uploads.map((u) => u.path) },
      })
      onSubmitted()
      setDone(true)
    } catch (err) {
      setError(getErrorMessage(err))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="fit-upload-title"
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 sm:items-center sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="flex max-h-[92vh] w-full max-w-lg flex-col overflow-hidden rounded-t-2xl bg-white text-neutral-950 sm:rounded-2xl dark:bg-neutral-950 dark:text-white">
        <div className="flex items-start justify-between gap-3 border-b border-neutral-200 px-5 py-4 dark:border-neutral-800">
          <div className="min-w-0">
            <h2 id="fit-upload-title" className="text-lg font-bold">
              Upload your fit
            </h2>
            <p className="truncate text-sm text-neutral-600 dark:text-neutral-400">
              {productName}
            </p>
          </div>
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            className="rounded-full p-1.5 hover:bg-neutral-100 dark:hover:bg-neutral-800"
          >
            <X size={20} />
          </button>
        </div>

        {done ? (
          <div className="px-5 py-10 text-center">
            <p className="text-lg font-bold">Thanks! 🙌</p>
            <p className="mt-2 text-sm text-neutral-600 dark:text-neutral-400">
              We’ll review your photo within 24 hours. We’ll email you once it’s
              live.
            </p>
            <button
              type="button"
              onClick={onClose}
              className="mt-6 rounded-full bg-neutral-950 px-5 py-2 text-sm font-semibold text-white dark:bg-white dark:text-neutral-950"
            >
              Done
            </button>
          </div>
        ) : (
          <>
            <div className="space-y-5 overflow-y-auto px-5 py-4">
              <div>
                <span className={labelClassName}>
                  Photos (up to {FIT_UPLOAD_MAX_PHOTOS})
                </span>
                <div className="flex flex-wrap gap-2">
                  {photos.map((p, i) => (
                    <div key={p.preview} className="relative size-20">
                      <img
                        src={p.preview}
                        alt=""
                        className="h-full w-full rounded-lg object-cover"
                      />
                      <button
                        type="button"
                        aria-label={`Remove photo ${i + 1}`}
                        onClick={() => {
                          URL.revokeObjectURL(p.preview)
                          setPhotos((prev) => prev.filter((_, j) => j !== i))
                        }}
                        className="absolute -top-1.5 -right-1.5 rounded-full bg-neutral-950 p-0.5 text-white"
                      >
                        <X size={13} />
                      </button>
                    </div>
                  ))}
                  {photos.length < FIT_UPLOAD_MAX_PHOTOS && (
                    <label className="flex size-20 cursor-pointer flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-neutral-400 text-xs text-neutral-600 hover:border-neutral-900 dark:text-neutral-400 dark:hover:border-white">
                      <ImagePlus size={20} aria-hidden />
                      {preparing ? 'Adding…' : 'Add'}
                      <input
                        type="file"
                        accept={FIT_UPLOAD_ACCEPT}
                        multiple
                        disabled={preparing}
                        className="sr-only"
                        onChange={(e) => {
                          void addPhotos(e.target.files)
                          e.target.value = ''
                        }}
                      />
                    </label>
                  )}
                </div>
              </div>

              <div>
                <span className={labelClassName}>Size you wore *</span>
                <div className="flex flex-wrap gap-2">
                  {SIZES_WORN.map((size) => (
                    <button
                      key={size}
                      type="button"
                      onClick={() => setSizeWorn(size)}
                      className={chipClassName(sizeWorn === size)}
                    >
                      {size}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <span className={labelClassName}>How does it fit? *</span>
                <div className="flex flex-wrap gap-2">
                  {FIT_FEEDBACK.map((value) => (
                    <button
                      key={value}
                      type="button"
                      onClick={() => setFitFeedback(value)}
                      className={chipClassName(fitFeedback === value)}
                    >
                      {FIT_FEEDBACK_LABELS[value]}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <span className={labelClassName}>Your height *</span>
                <div className="flex gap-2">
                  <select
                    aria-label="Feet"
                    value={feet}
                    onChange={(e) => setFeet(e.target.value)}
                    className={fieldClassName}
                  >
                    <option value="">ft</option>
                    {[4, 5, 6, 7].map((f) => (
                      <option key={f} value={f}>
                        {f} ft
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label="Inches"
                    value={inches}
                    onChange={(e) => setInches(e.target.value)}
                    className={fieldClassName}
                  >
                    <option value="">in</option>
                    {Array.from({ length: 12 }, (_, i) => (
                      <option key={i} value={i}>
                        {i} in
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <span className={labelClassName}>
                  Body type{' '}
                  <span className="font-normal text-neutral-500">
                    (optional)
                  </span>
                </span>
                <div className="flex flex-wrap gap-2">
                  {BODY_TYPES.map((value) => (
                    <button
                      key={value}
                      type="button"
                      onClick={() =>
                        setBodyType((prev) => (prev === value ? '' : value))
                      }
                      className={chipClassName(bodyType === value)}
                    >
                      {BODY_TYPE_LABELS[value]}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label htmlFor="fit-weight" className={labelClassName}>
                  Weight in kg{' '}
                  <span className="font-normal text-neutral-500">
                    (optional)
                  </span>
                </label>
                <input
                  id="fit-weight"
                  inputMode="numeric"
                  value={weightKg}
                  onChange={(e) =>
                    setWeightKg(e.target.value.replace(/\D/g, '').slice(0, 3))
                  }
                  className={`${fieldClassName} max-w-32`}
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="fit-name" className={labelClassName}>
                    First name{' '}
                    <span className="font-normal text-neutral-500">
                      (optional)
                    </span>
                  </label>
                  <input
                    id="fit-name"
                    value={name}
                    maxLength={60}
                    onChange={(e) => setName(e.target.value)}
                    className={fieldClassName}
                  />
                </div>
                <div>
                  <label htmlFor="fit-handle" className={labelClassName}>
                    Instagram{' '}
                    <span className="font-normal text-neutral-500">
                      (optional)
                    </span>
                  </label>
                  <input
                    id="fit-handle"
                    value={handle}
                    placeholder="@username"
                    autoCapitalize="none"
                    onChange={(e) => setHandle(e.target.value)}
                    className={fieldClassName}
                  />
                </div>
              </div>

              <div>
                <label htmlFor="fit-email" className={labelClassName}>
                  Email *
                </label>
                <input
                  id="fit-email"
                  type="email"
                  inputMode="email"
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className={fieldClassName}
                />
                <p className="mt-1 text-xs text-neutral-500">
                  Never shown publicly. We’ll email you when your fit is live.
                </p>
              </div>

              <div>
                <label htmlFor="fit-caption" className={labelClassName}>
                  Caption{' '}
                  <span className="font-normal text-neutral-500">
                    (optional)
                  </span>
                </label>
                <textarea
                  id="fit-caption"
                  rows={2}
                  maxLength={FIT_CAPTION_MAX}
                  value={caption}
                  onChange={(e) => setCaption(e.target.value)}
                  className={fieldClassName}
                />
                <p className="mt-1 text-right text-xs text-neutral-500">
                  {caption.length}/{FIT_CAPTION_MAX}
                </p>
              </div>

              {/* Honeypot: hidden from people, filled by bots. */}
              <div
                aria-hidden="true"
                className="absolute -left-[9999px] h-0 overflow-hidden"
              >
                <label>
                  Website
                  <input
                    tabIndex={-1}
                    autoComplete="off"
                    value={website}
                    onChange={(e) => setWebsite(e.target.value)}
                  />
                </label>
              </div>

              <label className="flex items-start gap-2.5 text-sm">
                <input
                  type="checkbox"
                  checked={consent}
                  onChange={(e) => setConsent(e.target.checked)}
                  className="mt-0.5 size-4 shrink-0"
                />
                <span>
                  I own this photo and allow SPADES to show it on the website
                  and social media.
                </span>
              </label>
            </div>

            <div className="border-t border-neutral-200 px-5 py-4 dark:border-neutral-800">
              {error && (
                <p className="mb-3 text-sm text-red-600 dark:text-red-400">
                  {error}
                </p>
              )}
              <button
                type="button"
                disabled={
                  submitting || preparing || photos.length === 0 || !consent
                }
                onClick={() => void handleSubmit()}
                className="w-full rounded-full bg-neutral-950 py-3 text-sm font-semibold text-white disabled:opacity-40 dark:bg-white dark:text-neutral-950"
              >
                {submitting ? 'Uploading…' : 'Submit my fit'}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
