/**
 * Server-only Resend API client, called via plain fetch (same approach as
 * lib/xendit/client.ts) rather than adding the `resend` package as a
 * dependency.
 *
 * Never import this from a route component or anything that could end up in
 * the browser bundle. The guard fires at call time (not module top-level) —
 * a throw-on-import would crash the whole page's hydration if this module
 * ever ends up merely *imported* into a client bundle by accident, even
 * without sendEmail ever being called.
 */
import { recordEmailFailure } from './record-failure'

const RESEND_API_BASE = 'https://api.resend.com'

function requireEnv(name: string): string {
  const value = process.env[name]
  if (!value) {
    throw new Error(
      `Missing ${name}. Check your .env file against .env.example.`,
    )
  }
  return value
}

/**
 * Wraps a from-address env var with a friendly display name for Resend's
 * `from` field ("Name <email>") — inboxes show the name instead of the
 * bare address. Passes an unset env var straight through as `undefined` so
 * sendEmail()'s own RESEND_FROM_EMAIL fallback (and its "Missing X" error)
 * still kick in normally. Some of these env vars are already configured in
 * Vercel as "Some Name <email>" rather than a bare address — the bare email
 * is extracted first so `name` always wins rather than either double-
 * wrapping into an invalid nested `<...>` (a 422 from Resend) or silently
 * keeping whatever generic name was already there.
 */
export function withDisplayName(
  name: string,
  email: string | undefined,
): string | undefined {
  if (!email) return email
  const bareEmail = /<([^>]+)>/.exec(email)?.[1] ?? email
  return `${name} <${bareEmail}>`
}

export interface SendEmailInput {
  to: string
  subject: string
  html: string
  /** Overrides RESEND_FROM_EMAIL for this one send — each automation cron
   *  resolves its own optional category-specific env var (e.g.
   *  RESEND_FROM_EMAIL_ABANDONED_CART) and passes it here, falling back to
   *  undefined (this function's own RESEND_FROM_EMAIL default) when that
   *  category has no override configured. */
  from?: string
  /** Sets the Reply-To header — used by the order-emails thread
   *  (src/server/admin/order-emails.ts) to route a customer's reply back
   *  through Resend's inbound webhook to the right order, rather than to
   *  `from`'s inbox. Every other caller omits this and gets Resend's
   *  default (replies go to `from`). */
  replyTo?: string
  /** Resend fetches each file itself from `path` server-to-server — never
   *  base64-encode a file into this call, that would just move the same
   *  serverFn-body-size problem (see createOrderEmailAttachmentUploadUrl's
   *  own comment) into the email-sending step instead. `path` is the
   *  public Supabase Storage URL from a signed upload. */
  attachments?: Array<{ filename: string; path: string }>
}

/** Builds the per-order Reply-To address that routes a customer's reply
 *  back through the Resend inbound webhook into that order's Emails thread
 *  (src/routes/api/webhooks/resend-inbound.ts) — shared by the ad-hoc
 *  order-emails send (src/server/admin/order-emails.ts) and the automatic
 *  order-confirmation email, so replies to either land in the same place.
 *  Null until ORDER_EMAIL_INBOUND_DOMAIN is configured; sendEmail() still
 *  sends fine without it, just without a Reply-To. */
export function inboundReplyToAddress(orderId: string): string | undefined {
  const domain = process.env.ORDER_EMAIL_INBOUND_DOMAIN
  return domain ? `order-${orderId}@${domain}` : undefined
}

export async function sendEmail(
  input: SendEmailInput,
): Promise<{ id: string }> {
  if (typeof window !== 'undefined') {
    throw new Error(
      'sendEmail() was called from a browser context. The Resend API key must never run client-side.',
    )
  }

  // Manual orders for customers without an email use placeholder addresses
  // on the reserved `.invalid` domain (see server/admin/manual-orders.ts).
  // Never send to those: it would only bounce and hurt sender reputation.
  if (/\.invalid>?$/i.test(input.to.trim())) {
    return { id: '' }
  }

  const apiKey = requireEnv('RESEND_API_KEY')
  const from = input.from ?? requireEnv('RESEND_FROM_EMAIL')

  const res = await fetch(`${RESEND_API_BASE}/emails`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from,
      to: input.to,
      subject: input.subject,
      html: input.html,
      ...(input.replyTo ? { reply_to: input.replyTo } : {}),
      ...(input.attachments?.length ? { attachments: input.attachments } : {}),
    }),
  }).catch(async (err: unknown) => {
    await recordEmailFailure(input.to, input.subject, 'Resend unreachable')
    throw err
  })

  if (!res.ok) {
    const body = await res.text()
    await recordEmailFailure(
      input.to,
      input.subject,
      `Resend error ${res.status}`,
    )
    throw new Error(`Resend send failed (${res.status}): ${body}`)
  }

  return (await res.json()) as { id: string }
}
