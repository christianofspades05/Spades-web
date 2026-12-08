import { z } from 'zod'
import { GIFT_CARD_DENOMINATIONS_CENTS } from '#/lib/gift-cards/gift-card'

export const giftCardPurchaseSchema = z
  .object({
    amountCents: z
      .number()
      .int()
      .refine(
        (v) => (GIFT_CARD_DENOMINATIONS_CENTS as readonly number[]).includes(v),
        'Please choose a gift card amount.',
      ),
    buyerName: z.string().trim().min(1, 'Please enter your name.').max(120),
    buyerEmail: z
      .string()
      .trim()
      .toLowerCase()
      .email('Please enter a valid email.'),
    forSomeoneElse: z.boolean().default(false),
    recipientName: z.string().trim().max(120).optional(),
    recipientEmail: z.string().trim().toLowerCase().optional(),
    message: z.string().trim().max(300).optional(),
  })
  .superRefine((v, ctx) => {
    if (!v.forSomeoneElse) return
    if (!v.recipientName) {
      ctx.addIssue({
        code: 'custom',
        path: ['recipientName'],
        message: "Please enter the recipient's name.",
      })
    }
    if (
      !v.recipientEmail ||
      !z.string().email().safeParse(v.recipientEmail).success
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['recipientEmail'],
        message: "Please enter the recipient's email.",
      })
    }
  })
export type GiftCardPurchaseInput = z.infer<typeof giftCardPurchaseSchema>
