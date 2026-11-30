import { z } from 'zod'

/** Staff-side create/update form for a community event — admin/community.
 *  One flat shape for both event types; which fields are required depends
 *  on eventType and is enforced in withEventRules below. For a giveaway,
 *  startsAt = entries open and endsAt = the draw date. */
const eventFieldsSchema = z.object({
  eventType: z.enum(['regular', 'giveaway']).default('regular'),
  name: z.string().trim().min(1).max(200),
  // Regular events only (required there); ignored for a giveaway.
  locationName: z.string().trim().max(200).default(''),
  locationMapUrl: z.string().trim().url().max(500).optional().or(z.literal('')),
  imageUrl: z.string().trim().url().max(500).optional().or(z.literal('')),
  // Powers the storefront "event near you" popup (NearbyEventPopup.tsx) —
  // optional; an event with either unset just never participates in it.
  latitude: z.number().min(-90).max(90).optional(),
  longitude: z.number().min(-180).max(180).optional(),
  startsAt: z.string().trim().min(1),
  endsAt: z.string().trim().min(1),
  // Regular events only (required there); a giveaway is unlimited.
  totalSlots: z.number().int().min(1).max(100000).optional(),
  // Forced to 0 server-side for a giveaway.
  feePesos: z.number().min(0).default(0),
  // Giveaway only.
  prizeWorthPesos: z.number().min(0).max(100_000_000).optional(),
  winnerCount: z.number().int().min(1).max(10000).optional(),
  instagramPostUrl: z
    .string()
    .trim()
    .url()
    .max(500)
    .optional()
    .or(z.literal('')),
  joinSteps: z.array(z.string().trim().min(1).max(500)).max(20).default([]),
  isActive: z.boolean().default(true),
})
export type EventInput = z.infer<typeof eventFieldsSchema>

// .superRefine() returns a ZodEffects wrapper, which has no .extend() — so
// the cross-field rules are applied to each shape (plain create, create+id
// for update) separately, after extending, rather than once up front.
function withEventRules<TSchema extends z.ZodType<EventInput>>(
  schema: TSchema,
) {
  return schema.superRefine((data, ctx) => {
    const giveaway = data.eventType === 'giveaway'
    if (new Date(data.endsAt) <= new Date(data.startsAt)) {
      ctx.addIssue({
        code: 'custom',
        message: giveaway
          ? 'The draw date must be after entries open.'
          : 'End time must be after the start time.',
        path: ['endsAt'],
      })
    }
    if (giveaway) {
      if (data.prizeWorthPesos === undefined)
        ctx.addIssue({
          code: 'custom',
          message: 'Enter the prize worth.',
          path: ['prizeWorthPesos'],
        })
      if (data.winnerCount === undefined)
        ctx.addIssue({
          code: 'custom',
          message: 'Enter the number of winners.',
          path: ['winnerCount'],
        })
      if (!data.instagramPostUrl)
        ctx.addIssue({
          code: 'custom',
          message: 'Add the Instagram post link.',
          path: ['instagramPostUrl'],
        })
      if (data.joinSteps.length === 0)
        ctx.addIssue({
          code: 'custom',
          message: 'Add at least one "how to join" step.',
          path: ['joinSteps'],
        })
    } else {
      if (!data.locationName)
        ctx.addIssue({
          code: 'custom',
          message: 'Enter the place.',
          path: ['locationName'],
        })
      if (data.totalSlots === undefined)
        ctx.addIssue({
          code: 'custom',
          message: 'Enter the number of slots.',
          path: ['totalSlots'],
        })
    }
  })
}

export const eventInputSchema = withEventRules(eventFieldsSchema)

export const updateEventSchema = withEventRules(
  eventFieldsSchema.extend({ id: z.string().uuid() }),
)

/** Guest registration — no account required, just enough to reserve a
 *  slot and receive a confirmation/receipt email. Age is a plain integer
 *  (not a date of birth) since the only thing an event organizer needs is
 *  "how old are they," not a verifiable birth date. */
export const registerForEventSchema = z.object({
  eventId: z.string().uuid(),
  fullName: z.string().trim().min(1).max(120),
  age: z.number().int().min(0).max(130),
  email: z.string().trim().email().max(200),
  phone: z.string().trim().min(1).max(30),
})
export type RegisterForEventInput = z.infer<typeof registerForEventSchema>

/** Staff manually adding a registrant (admin/community/$eventId) — same
 *  shape as the public registration, except email and phone are optional.
 *  The public flow always needs a real email (Xendit receipt,
 *  confirmation email) and phone; an offline/walk-in/comped signup staff
 *  enters directly may not have either on hand. */
export const addEventRegistrationSchema = registerForEventSchema.extend({
  email: z.string().trim().email().max(200).optional(),
  phone: z.string().trim().max(30).optional(),
})
export type AddEventRegistrationInput = z.infer<
  typeof addEventRegistrationSchema
>
