import { z } from 'zod'

const ORDER_STATUSES = [
  'pending_payment',
  'paid',
  'processing',
  'packed',
  'shipped',
  'delivered',
  'cancelled',
  'refunded',
  'failed',
] as const

const SHIPMENT_STATUSES = [
  'pending',
  'packed',
  'in_transit',
  'out_for_delivery',
  'delivered',
  'failed',
  'returned_to_sender',
] as const

const CANCELLATION_REASONS = [
  'failed_delivery',
  'customer_request',
  'out_of_stock',
] as const

export const orderStatusUpdateSchema = z.object({
  orderId: z.string().uuid(),
  status: z.enum(ORDER_STATUSES),
})

export const shipmentUpdateSchema = z.object({
  orderId: z.string().uuid(),
  carrier: z.string().trim().max(100).optional(),
  trackingNumber: z.string().trim().max(200).optional(),
  trackingUrl: z.string().trim().max(500).optional(),
  status: z.enum(SHIPMENT_STATUSES),
})

export const cancelOrderSchema = z.object({
  orderId: z.string().uuid(),
  restock: z.boolean(),
  reason: z.enum(CANCELLATION_REASONS),
  /** Only with reason 'out_of_stock': the order lines that were missing,
   *  each optionally with the available quantity staff counted for that
   *  variant — applied after any restock so the final number is exactly
   *  what they typed. */
  outOfStockItems: z
    .array(
      z.object({
        orderItemId: z.string().uuid(),
        availableQuantity: z.number().int().min(0).max(100_000).nullable(),
      }),
    )
    .max(50)
    .optional(),
})

export const bulkCancelOrdersSchema = z.object({
  orderIds: z.array(z.string().uuid()).min(1),
  restock: z.boolean(),
  reason: z.enum(CANCELLATION_REASONS),
  /** Only with reason 'failed_delivery': how many units of each order line
   *  staff confirmed came back from the courier. Lines not listed are
   *  treated as fully returned (e.g. a selected order not on screen). */
  returnedItems: z
    .array(
      z.object({
        orderItemId: z.string().uuid(),
        returnedQuantity: z.number().int().min(0).max(999),
      }),
    )
    .max(2000)
    .optional(),
})

const orderItemEditSchema = z.object({
  // Existing order_item row id, or null for a brand-new line being added.
  id: z.string().uuid().nullable(),
  variantId: z.string().uuid(),
  quantity: z.number().int().min(1).max(999),
})

// Client submits the entire desired final item list, not a diff — the
// server (updateOrderItems, src/server/admin/orders.ts) figures out what
// changed by comparing this against what's currently in the database. Any
// existing order_item id absent from this array is being removed.
export const updateOrderItemsSchema = z.object({
  orderId: z.string().uuid(),
  items: z
    .array(orderItemEditSchema)
    .min(1, 'An order must have at least one item'),
  /** Email the customer the updated items and total (storefront only). */
  notifyCustomer: z.boolean().optional(),
})

export type OrderStatusUpdateInput = z.infer<typeof orderStatusUpdateSchema>
export type ShipmentUpdateInput = z.infer<typeof shipmentUpdateSchema>
export type CancelOrderInput = z.infer<typeof cancelOrderSchema>
export type BulkCancelOrdersInput = z.infer<typeof bulkCancelOrdersSchema>
export type OrderItemEditInput = z.infer<typeof orderItemEditSchema>
export type UpdateOrderItemsInput = z.infer<typeof updateOrderItemsSchema>
