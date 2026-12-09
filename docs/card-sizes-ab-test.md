# Available sizes on product cards + "My size" filter (A/B test)

Flag: `ff_card_sizes` · code: `src/lib/experiments/card-sizes.ts`,
`src/lib/storefront/card-sizes.ts` · migration `0151_card_sizes_ab_test.sql`.

## What shoppers see

- **A**: current cards, unchanged.
- **B**:
  - In-stock sizes under the price, for example `M · L · 2XL`. Sold-out sizes are never shown.
  - `S–3XL` when every size is in stock.
  - "Few sizes left" when only 1–2 sizes remain.
  - At most one "Only N left in X" line per card.
  - A `PO` mark on pre-order sizes.
  - Tapping a size opens the product with that size picked (`?size=L`).
  - A sticky "My size" row on home, collections and /products. It is saved in the browser and preselects the size on product pages when that size is in stock.

## How the split works

- **Start date:** Dec 9, 2026, 00:00 Manila (moved up from Dec 17 at the owner's request), planned for 14 days (to Dec 23). The 12.12 sale falls inside the test; both groups get it equally, so the A vs B comparison stays fair. It keeps running until someone picks a winner.
- **Assignment:** a small script in the page `<head>` assigns A or B 50/50 and stores it in the `ab_cs` cookie for a year. It sets `<html data-ab-cs>` before the page paints. CSS shows the B parts from that attribute.
  - Cached pages stay the same for everyone, so the CDN cache is still shared and the layout doesn't jump.
- **Tagging:** the server adds the group to every `storefront_visits` row, both in `metadata.ab_card_sizes` and in the indexed `ab_card_sizes` column. It also adds it to orders as `orders.ab_card_sizes`.
  - For online payments, the group goes through `checkout_reservations` and a trigger copies it onto the order.
  - The group is read from the cookie and never trusted from the request body.
- **Kill switch:** Admin → Analytics → A/B Test. Everyone is back to A within about a minute, and nothing more gets tagged.
- **Staff preview:** `?ff=card_sizes` shows B on your own browser; `?ff=off` clears it.
- **New events:**
  - `size_filter_set` (metadata `{ size }`)
  - `size_chip_click` (product + `{ size }`)

## Results

Admin → Analytics → **A/B Test** compares, for A and B:

- visitors
- product views per visitor
- add-to-cart rate
- checkout starts
- orders per visitor
- AOV

The same numbers come straight from SQL:

```sql
select * from ab_card_sizes_report('2026-12-08T16:00:00Z', '2026-12-22T16:00:00Z');
```

## Data and performance

- **/products, search, "You may also like":** these read the new `sizes` column on `storefront_product_listing`, in the same query as before.
  - The My size filter on /products runs on the server as one `sizes @> [{"size":"L","available":true}]` query, with the size in the URL.
- **Home and collection grids:** these already load variants and stock, so sizes are computed from that data. Filtering uses CSS on `data-card-sizes`. There are no extra requests per card.
- **Freshness:** listing pages stay CDN-cached (`s-maxage=60, stale-while-revalidate=300`), with a 60s server data cache.
  - Staff stock edits clear the data cache right away.
  - Sales and marketplace syncs show up within about a minute, or a few minutes for an edge copy that is still serving stale-while-revalidate.

## Vercel cost drivers (Nov 8 – Dec 8, 2026: $112 billed)

| # | Driver | Cost | Quick fix |
|---|---|---|---|
| 1 | CDN Requests | $46 | Every request counts, including JS chunks (about 240 per build), images and bots. Turn on Vercel Firewall's managed bot rules or challenge mode for known scrapers. Keep product-card carousels lazy, which is already done. |
| 2 | Fast Origin Transfer + Runtime Cache reads/writes | $8 + $7.50 | Pages missing the CDN cache are the cost. Keep listing pages on `STOREFRONT_CACHE_HEADERS`. Raise `s-maxage` on home/collections from 60s to 300s if a few minutes of stock lag is OK. Avoid writing to Runtime Cache on every miss for rarely-read keys. |
| 3 | Fluid CPU + memory + invocations | $7 + $3 | Mostly tracking events (about 70k `storefront_visits` rows a day, each its own request) and uncached SSR. Batch or sample low-value events (for example `shipping_estimate_view`, `reviews_snippet_view`, `ugc_view`, about 16k a day) into fewer requests. |

The Pro plan and the extra seat ($40) are fixed. Image optimization is under $1.

This change adds no per-card requests and no new uncached pages. The /products size filter is one extra cached URL per size.
