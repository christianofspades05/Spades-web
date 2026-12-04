/**
 * schema.org Product JSON-LD for Google rich results. Rating data is this
 * product's own approved reviews only — never the store-wide rating.
 */
import type { PublicReview } from '#/lib/reviews/snippets'

const MAX_REVIEWS_IN_LD = 10

export function buildProductJsonLd({
  name,
  description,
  images,
  url,
  brandName,
  lowPriceCents,
  highPriceCents,
  inStock,
  reviews,
  averageRating,
}: {
  name: string
  description: string | null
  images: string[]
  url: string
  brandName: string
  lowPriceCents: number
  highPriceCents: number
  inStock: boolean
  reviews: PublicReview[]
  averageRating: number
}): Record<string, unknown> {
  const peso = (cents: number) => (cents / 100).toFixed(2)
  const ld: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name,
    image: images.slice(0, 5),
    ...(description ? { description: description.slice(0, 5000) } : {}),
    brand: { '@type': 'Brand', name: brandName },
    url,
    offers: {
      '@type': 'AggregateOffer',
      priceCurrency: 'PHP',
      lowPrice: peso(lowPriceCents),
      highPrice: peso(highPriceCents),
      availability: inStock
        ? 'https://schema.org/InStock'
        : 'https://schema.org/OutOfStock',
      url,
    },
  }
  if (reviews.length > 0) {
    ld.aggregateRating = {
      '@type': 'AggregateRating',
      ratingValue: averageRating.toFixed(2),
      reviewCount: reviews.length,
      bestRating: 5,
      worstRating: 1,
    }
    ld.review = reviews.slice(0, MAX_REVIEWS_IN_LD).map((r) => ({
      '@type': 'Review',
      reviewRating: {
        '@type': 'Rating',
        ratingValue: r.rating,
        bestRating: 5,
        worstRating: 1,
      },
      author: { '@type': 'Person', name: r.displayName ?? 'Customer' },
      datePublished: r.createdAt.slice(0, 10),
      ...(r.reviewText ? { reviewBody: r.reviewText.slice(0, 1000) } : {}),
    }))
  }
  return ld
}

export function ProductJsonLd({ data }: { data: Record<string, unknown> }) {
  // "<" escaped so review text can never close the script tag.
  const json = JSON.stringify(data).replace(/</g, '\\u003c')
  return (
    <script
      type="application/ld+json"
      dangerouslySetInnerHTML={{ __html: json }}
    />
  )
}
