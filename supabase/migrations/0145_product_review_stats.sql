-- Per-product review stats for the storefront: star rating on product cards
-- ("★ 4.9 (128)" at 3+ reviews), the rating line + 5★–1★ bars on the
-- product page, and the brand-wide "store rating" shown on products with no
-- reviews of their own.
--
-- A plain view, not a materialized one: ~1.5k approved reviews aggregate in
-- well under a millisecond, so it is always current the moment a review is
-- approved/rejected — nothing to refresh. The app reads every row once into
-- a 10-minute shared cache (server/reviews/stats.ts), so collection pages
-- never query it per product.
--
-- Approved reviews only. Read-only, no personal data (no names/emails).
create or replace view product_review_stats
with (security_invoker = true) as
select
  r.product_id,
  p.brand,
  count(*)::int as review_count,
  round(avg(r.rating)::numeric, 2)::float8 as avg_rating,
  count(*) filter (where r.rating = 5)::int as rating_5,
  count(*) filter (where r.rating = 4)::int as rating_4,
  count(*) filter (where r.rating = 3)::int as rating_3,
  count(*) filter (where r.rating = 2)::int as rating_2,
  count(*) filter (where r.rating = 1)::int as rating_1,
  count(*) filter (where cardinality(r.photo_urls) > 0)::int as photo_count
from reviews r
join products p on p.id = r.product_id
where r.status = 'approved'
group by r.product_id, p.brand;

grant select on product_review_stats to anon, authenticated, service_role;
