import { defineConfig } from 'vite'

import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import { nitro } from 'nitro/vite'

import viteReact from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// Every file the browser downloads is a billed Vercel CDN request. Route-
// level code splitting left the storefront loading ~66 separate JS files per
// first visit (58 of them under 2 KB), i.e. two thirds of all CDN requests.
// These groups merge our own code into two chunks (browser build only; the
// server build is untouched):
// - admin: admin page bodies + admin components, only loaded inside /admin.
//   Admin route *definitions* (no `tsr-split` query) and the server-function
//   stubs their loaders import stay out, because the route tree imports
//   those on every page and would drag the whole admin chunk along. Same for
//   the admin Card/ui helpers, which the creator portal also uses.
// - app: the rest of our own code (storefront pages + shared helpers).
// Dependencies aren't pulled in recursively (that dragged React into the
// admin chunk and made the storefront load it), so strictExecutionOrder
// keeps module execution order correct across the merged chunks.
// - vendor: the libraries every storefront page loads anyway (they were 11
//   separate files, all preloaded on every page). Listed by name so that
//   admin-only libraries (recharts and friends) stay in their own lazily
//   loaded chunk; a new dependency is NOT added here automatically. This
//   file must never import our own code (hence START_MODULE below), or its
//   name would change on every deploy and returning shoppers would download
//   all of it again.
const ADMIN_MODULE =
  /[\\/]src[\\/](?:routes[\\/]admin[^?]*\?.*tsr-split|components[\\/]admin[\\/](?!Card\.|ui\.))/
// react-start's startup code imports our routes, so it counts as our own.
const START_MODULE =
  /[\\/]@tanstack[\\/](?:react-start|react-start-client|start-client-core[\\/]dist[\\/]esm[\\/]client)[\\/]/
const OWN_MODULE = new RegExp(`[\\\\/]src[\\\\/]|${START_MODULE.source}`)
const VENDOR_MODULE =
  /[\\/]node_modules[\\/](?:react|react-dom|scheduler|use-sync-external-store|@tanstack[\\/][^\\/]+|seroval|seroval-plugins|cookie|cookie-es|@supabase[\\/][^\\/]+|iceberg-js|tslib|zod|lucide-react|@vercel[\\/]functions)[\\/]|vite[\\/]preload-helper/

/** Home, product and collection pages. See the route that uses it. */
const AD_TAG_FREE_PAGES = '^/(?:(?:products|collections)/[^/]+)?$'
const AD_TAGS = [
  'fbclid',
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_content',
  'utm_term',
  'utm_id',
]

const config = defineConfig({
  resolve: { tsconfigPaths: true },
  environments: {
    client: {
      build: {
        rolldownOptions: {
          output: {
            strictExecutionOrder: true,
            codeSplitting: {
              includeDependenciesRecursively: false,
              groups: [
                {
                  name: 'vendor',
                  test: (id: string) =>
                    VENDOR_MODULE.test(id) && !START_MODULE.test(id),
                  priority: 3,
                },
                { name: 'admin', test: ADMIN_MODULE, priority: 2 },
                { name: 'app', test: OWN_MODULE, priority: 1 },
              ],
            },
          },
        },
      },
    },
  },
  plugins: [
    tailwindcss(),
    tanstackStart(),
    nitro({
      // `functions` sets the base config applied to the app's single
      // catch-all server function (__server.func — every page load AND
      // every admin server action, e.g. clicking "Recheck last 30 days" on
      // a Channels page, goes through it). Left unconfigured, Vercel's
      // short default timeout silently killed longer-running admin actions
      // (a wide-window marketplace order pull) with no error surfaced
      // anywhere — the request just never came back. This base 800s can't
      // be narrowed further without also clipping that admin action, since
      // every server function (including it) shares this one catch-all —
      // there's no route-level way to give just that action a long timeout.
      // 800s is the max Vercel allows at all, available because Fluid
      // Compute is enabled on this project (a plain Pro function without it
      // caps at 300s).
      //
      // `functionRules` below DOES let cron routes be split apart, since
      // each one is a real, separately-addressable HTTP route (unlike the
      // admin action above) — a stuck or slow cron route now only risks
      // billing for its own ceiling, not the global 800s max, and a bug in
      // one no longer masks a timeout in another. Only the two
      // marketplace-sync crons do genuinely long, sequential per-order work
      // and keep the full 800s; the rest do small, bounded work.
      vercel: {
        functions: { maxDuration: 800 },
        functionRules: {
          '/api/cron/sync-channels-daily': { maxDuration: 800 },
          '/api/cron/sync-channels-pull-orders': { maxDuration: 800 },
          '/api/cron/abandoned-cart': { maxDuration: 300 },
          '/api/cron/birthday': { maxDuration: 60 },
          '/api/cron/review-requests': { maxDuration: 60 },
          '/api/cron/sync-exchange-rates': { maxDuration: 60 },
          '/api/cron/expire-unpaid-orders': { maxDuration: 60 },
        },
        // Vercel serves files from public/ with `max-age=0, must-revalidate`
        // by default, so the browser re-checks the logos, favicons, manifest
        // and payment icons on EVERY page view — each check is a billed CDN
        // request (~8K/12h per logo, ~4.7K per payment icon, matching page
        // views 1:1). Letting browsers keep them for a week cuts that to
        // roughly one request per visitor per week. Not `immutable`: these
        // filenames aren't content-hashed, so a replaced logo still reaches
        // everyone within a week (rename the file to force it sooner).
        // Prepended ahead of Nitro's own routes; `continue` lets routing
        // fall through to the filesystem so the file is still served.
        config: {
          routes: [
            {
              src: '^/(?:payments/[^/]+\\.svg|[^/]+\\.(?:png|ico|svg)|manifest\\.json)$',
              headers: {
                'cache-control':
                  'public, max-age=604800, stale-while-revalidate=86400',
              },
              continue: true,
            },
            // Every Facebook click has its own ?fbclid=, which made each ad
            // visitor a separate page to render. The server never reads
            // these tags, so drop them from the request Vercel handles and
            // let ad visitors share the same saved copy as everyone else.
            // The shopper's own address bar is untouched: the Meta Pixel,
            // FbclidCapture and VisitTracker read them there.
            // Only pages that never redirect may be listed. /products and
            // /collections (exactly) redirect, which would lose the tags
            // for good.
            {
              src: AD_TAG_FREE_PAGES,
              transforms: AD_TAGS.map((key) => ({
                type: 'request.query' as const,
                op: 'delete' as const,
                target: { key },
              })),
              continue: true,
            },
          ],
        },
      },
    }),
    viteReact(),
  ],
})

export default config
