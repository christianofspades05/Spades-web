import { Fragment } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import {
  HOME_EAGER_PRODUCT_GRIDS,
  loadStorefrontSections,
} from '#/server/storefront/sections'
import {
  COMMUNITY_FITS_INITIAL,
  loadCommunityFits,
} from '#/server/storefront/community-fits'
import { listOngoingEvents } from '#/server/events/queries'
import { SectionBlock } from '#/components/storefront/SectionBlock'
import { MySizeBar } from '#/components/storefront/MySizeBar'
import { CommunityFitsSection } from '#/components/storefront/CommunityFitsSection'
import { EventsSection } from '#/components/storefront/EventsSection'
import { GiftCardsSection } from '#/components/storefront/GiftCardsSection'
import { STOREFRONT_CACHE_HEADERS } from '#/lib/utils/cache-control'
import { communityFitsInsertIndex } from '#/lib/storefront/community-fits-placement'
import { eventsInsertIndex } from '#/lib/storefront/events-placement'
import { SeasonalGiftLink } from '#/components/storefront/SeasonalGiftLink'

// Stable reference, so the carousel's load-the-rest effect doesn't re-run.
const loadAllCommunityFits = () => loadCommunityFits()

export const Route = createFileRoute('/')({
  headers: () => STOREFRONT_CACHE_HEADERS,
  loader: async ({ context }) => {
    const brand = context.storefrontScope.brand
    const [sections, communityFits, events] = await Promise.all([
      loadStorefrontSections({
        data: {
          page: 'home',
          brand,
          eagerProductGrids: HOME_EAGER_PRODUCT_GRIDS,
        },
      }),
      // Community Fits and events are Spades-only sections — Ysrael/Aspire
      // 365 never load or show them.
      brand === 'spades'
        ? loadCommunityFits({ data: { limit: COMMUNITY_FITS_INITIAL } })
        : Promise.resolve([]),
      brand === 'spades' ? listOngoingEvents() : Promise.resolve([]),
    ])
    return { sections, communityFits, events, brand }
  },
  component: Home,
})

function Home() {
  const { sections, communityFits, events, brand } = Route.useLoaderData()
  const { seasonalTheme } = Route.useRouteContext()
  // Christmas touches (shown by CSS only while the season is live — see
  // lib/theme/seasonal.ts): snow over the first hero image (admin switch,
  // off by default) and the gift-picks link right under it.
  const firstHeroIndex = sections.findIndex(
    (section) => section.type === 'hero' && Boolean(section.media_url),
  )
  const showSnow = Boolean(seasonalTheme?.snowEnabled) && firstHeroIndex >= 0
  const giftLink =
    seasonalTheme?.giftCollectionSlug && seasonalTheme.giftSectionTitle ? (
      <SeasonalGiftLink
        title={seasonalTheme.giftSectionTitle}
        collectionSlug={seasonalTheme.giftCollectionSlug}
      />
    ) : null
  const giftLinkIndex = firstHeroIndex >= 0 ? firstHeroIndex + 1 : 0
  const fitsIndex =
    communityFits.length > 0 ? communityFitsInsertIndex(sections) : -1
  const eventsIndex = events.length > 0 ? eventsInsertIndex(sections) : -1
  // Gift cards sit right after Community Events (same spot when there are
  // no events). Spades only.
  const giftCardsIndex = brand === 'spades' ? eventsInsertIndex(sections) : -1
  // The My size bar (card-sizes A/B test, B only) sits right above the
  // first product grid and stays stuck to the top from there on.
  const firstGridIndex = sections.findIndex(
    (section) => section.type === 'product_grid' && section.products.length > 0,
  )

  return (
    <div className="bg-white dark:bg-neutral-950">
      {sections.map((section, index) => (
        <Fragment key={section.id}>
          {index === eventsIndex && <EventsSection events={events} />}
          {index === giftCardsIndex && (
            <GiftCardsSection standalone={eventsIndex < 0} />
          )}
          {index === fitsIndex && (
            <CommunityFitsSection
              fits={communityFits}
              loadRest={
                communityFits.length >= COMMUNITY_FITS_INITIAL
                  ? loadAllCommunityFits
                  : undefined
              }
            />
          )}
          {index === giftLinkIndex && giftLink}
          {index === firstGridIndex && <MySizeBar />}
          {index === firstHeroIndex && showSnow ? (
            <div className="relative">
              <SectionBlock section={section} />
              <div className="xmas-snow" aria-hidden="true" />
            </div>
          ) : (
            <SectionBlock section={section} />
          )}
        </Fragment>
      ))}
      {giftLinkIndex === sections.length && giftLink}
      {eventsIndex === sections.length && <EventsSection events={events} />}
      {giftCardsIndex === sections.length && (
        <GiftCardsSection standalone={eventsIndex < 0} />
      )}
      {fitsIndex === sections.length && (
        <CommunityFitsSection
          fits={communityFits}
          loadRest={
            communityFits.length >= COMMUNITY_FITS_INITIAL
              ? loadAllCommunityFits
              : undefined
          }
        />
      )}
    </div>
  )
}
