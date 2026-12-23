import { ProductGrid } from '#/components/storefront/ProductGrid'
import { buttonPrimaryClassName } from '#/components/storefront/ui'
import { useLanguage } from '#/lib/i18n/LanguageContext'
import { optimizedImageUrl } from '#/lib/utils/image-optimize'
import type {
  RenderedProductGridSection,
  RenderedStorefrontSection,
} from '#/server/storefront/sections'
import { useDeferredGridProducts } from '#/components/storefront/useDeferredGridProducts'
import { SeasonalTitle } from '#/components/storefront/Snowflake'

// 1920 is the widest entry in vercel.json's images.sizes — appropriate for
// a full-bleed hero/CMS banner, which (unlike a product card) has no fixed
// display width of its own. An arbitrary width 400s per image-optimize.ts's
// own comment, so this must stay one of the declared sizes.
const HERO_IMAGE_WIDTH = 1920

export function SectionBlock({
  section,
}: {
  section: RenderedStorefrontSection
}) {
  const { language } = useLanguage()

  switch (section.type) {
    case 'hero':
      if (!section.media_url) return null
      return (
        // Plain <a>, not the typed <Link> — link_url is a staff-entered
        // destination that may be internal or a fully external URL, neither
        // of which the router's compile-time-typed route literals can cover.
        <a href={section.link_url || '/products'} className="block">
          <img
            src={optimizedImageUrl(section.media_url, HERO_IMAGE_WIDTH)}
            alt={section.title ?? ''}
            className="h-auto w-full object-cover"
          />
        </a>
      )

    case 'tagline': {
      const taglineTitle =
        (language === 'ja'
          ? section.title_ja
          : language === 'ko'
            ? section.title_ko
            : language === 'zh'
              ? section.title_zh
              : null) || section.title
      const taglineSubtitle =
        (language === 'ja'
          ? section.subtitle_ja
          : language === 'ko'
            ? section.subtitle_ko
            : language === 'zh'
              ? section.subtitle_zh
              : null) || section.subtitle
      return (
        <section className="bg-neutral-950 py-12 text-center text-white sm:py-16">
          <div className="mx-auto max-w-2xl px-6">
            {taglineTitle && (
              <h2 className="text-2xl font-black uppercase tracking-tight sm:text-3xl">
                {taglineTitle}
              </h2>
            )}
            {taglineSubtitle && (
              <p className="mt-3 whitespace-pre-line text-sm text-neutral-300 sm:text-base">
                {taglineSubtitle}
              </p>
            )}
          </div>
        </section>
      )
    }

    case 'image':
      if (!section.media_url) return null
      return section.link_url ? (
        <a href={section.link_url} className="block">
          <img
            src={optimizedImageUrl(section.media_url, HERO_IMAGE_WIDTH)}
            alt={section.title ?? ''}
            loading="lazy"
            className="h-auto w-full object-cover"
          />
        </a>
      ) : (
        <img
          src={optimizedImageUrl(section.media_url, HERO_IMAGE_WIDTH)}
          alt={section.title ?? ''}
          loading="lazy"
          className="h-auto w-full object-cover"
        />
      )

    case 'video':
      if (!section.media_url) return null
      return (
        <video
          src={section.media_url}
          className="aspect-video w-full object-cover"
          autoPlay
          loop
          muted
          playsInline
        />
      )

    case 'product_grid':
      return <ProductGridSection section={section} />

    default:
      return null
  }
}

function ProductGridSection({
  section,
}: {
  section: RenderedProductGridSection
}) {
  const { t, language } = useLanguage()
  const { products, status, placeholderRef } = useDeferredGridProducts(section)

  if (!section.collectionSlug || status === 'empty') return null
  const gridTitle =
    (language === 'ja'
      ? section.titleJa
      : language === 'ko'
        ? section.titleKo
        : language === 'zh'
          ? section.titleZh
          : null) || section.title
  return (
    <section
      ref={placeholderRef}
      className="mx-auto max-w-6xl px-6 py-14 sm:py-20"
    >
      {gridTitle && (
        <h2 className="mb-8 text-center text-sm font-bold uppercase tracking-[0.2em] text-neutral-950 dark:text-white">
          <SeasonalTitle>{gridTitle}</SeasonalTitle>
        </h2>
      )}
      {status === 'loading' ? (
        <ProductGridPlaceholder count={section.deferred ? 10 : 0} />
      ) : (
        <ProductGrid
          products={products}
          emptyMessage={t.collections.noProductsYet}
          columns={5}
        />
      )}
      <div className="mt-10 flex justify-center">
        <a
          href={section.linkUrl || `/collections/${section.collectionSlug}`}
          className={buttonPrimaryClassName}
        >
          {t.collections.viewAll}
        </a>
      </div>
    </section>
  )
}

/** Grey cards holding a lower homepage row's space while its products
 *  load, so the page doesn't jump when they arrive. Same grid as
 *  ProductGrid with columns={5}. */
function ProductGridPlaceholder({ count }: { count: number }) {
  return (
    <ul
      aria-hidden="true"
      className="grid grid-cols-2 gap-x-6 sm:grid-cols-3 sm:gap-x-8 lg:grid-cols-5"
    >
      {Array.from({ length: count }, (_, i) => (
        <li key={i} className="pb-10">
          <div className="aspect-square animate-pulse rounded-xl bg-neutral-100 dark:bg-neutral-900" />
          <div className="mt-3 h-4 w-3/4 rounded bg-neutral-100 dark:bg-neutral-900" />
          <div className="mt-1.5 h-4 w-1/3 rounded bg-neutral-100 dark:bg-neutral-900" />
        </li>
      ))}
    </ul>
  )
}
