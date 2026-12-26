import { Banknote } from 'lucide-react'

// All logos sit side by side in one file, so a product page makes one
// (billed) CDN request instead of eight. `x`/`width` locate each logo in
// that file, which is SHEET_HEIGHT units tall; `height` is its size on the
// page in px. The separate files next to it are the originals it was made
// from. Replacing a logo means re-making all.svg AND renaming it, since
// browsers keep it for a week (see the routes rule in vite.config.ts).
const SHEET_URL = '/payments/all.svg'
const SHEET_WIDTH = 2531.14
const SHEET_HEIGHT = 100

const LOGOS = [
  { alt: 'Visa', x: 0, width: 308.0, height: 16 },
  { alt: 'Mastercard', x: 328.0, width: 161.81, height: 16 },
  { alt: 'American Express', x: 509.81, width: 100.25, height: 16 },
  { alt: 'GCash', x: 630.06, width: 424.64, height: 14 },
  { alt: 'Maya', x: 1074.7, width: 344.19, height: 14 },
  { alt: 'QR Ph', x: 1438.89, width: 422.54, height: 14 },
  { alt: 'GoTyme', x: 1881.43, width: 318.6, height: 14 },
  { alt: 'SeaBank', x: 2220.03, width: 311.11, height: 14 },
]

export function PaymentBadges() {
  return (
    <div className="mt-8 border-t border-neutral-200 pt-6 dark:border-neutral-800">
      <p className="mb-3 text-xs font-semibold uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
        Payment methods
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {LOGOS.map((logo) => {
          const scale = logo.height / SHEET_HEIGHT
          return (
            <span
              key={logo.alt}
              className="flex h-8 items-center rounded-md border border-neutral-200 bg-white px-2.5"
            >
              <span
                role="img"
                aria-label={logo.alt}
                className="block bg-no-repeat"
                style={{
                  width: logo.width * scale,
                  height: logo.height,
                  backgroundImage: `url(${SHEET_URL})`,
                  backgroundSize: `${SHEET_WIDTH * scale}px ${logo.height}px`,
                  backgroundPosition: `${-logo.x * scale}px 0`,
                }}
              />
            </span>
          )
        })}
        <span className="flex h-8 items-center gap-1.5 rounded-md border border-neutral-200 bg-white px-2.5 text-xs font-medium text-neutral-700">
          <Banknote size={14} />
          Cash on Delivery
        </span>
      </div>
    </div>
  )
}
