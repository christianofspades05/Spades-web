/**
 * Domain-friendly types for the core ecommerce entities, layered on top of
 * the raw DB row shapes in `database.types.ts`. Prefer importing from here
 * in application code; import `database.types.ts` directly only inside
 * lib/supabase and server/ code that talks to Supabase.
 */
import type { Database } from './database.types'

export type {
  ActivityActorType,
  CartStatus,
  CodRestrictionScope,
  CollectionMatchType,
  CustomerAuthProvider,
  DiscountKind,
  DiscountScope,
  DiscountType,
  EmailAutomationEventType,
  EmailBlock,
  EmailBlockType,
  InventoryMovementType,
  MarketplaceConnectionStatus,
  MarketplaceName,
  MarketplaceSyncStatus,
  OrderCancellationReason,
  OrderSource,
  OrderStatus,
  PaymentProvider,
  PaymentStatus,
  ProductStatus,
  ProductType,
  ReturnStatus,
  ReviewStatus,
  ShipmentStatus,
  StaffRole,
  StorefrontPage,
  StorefrontSectionType,
  SyncLogStatus,
  WebhookSource,
  WebhookStatus,
} from './database.types'

export type Customer = Database['public']['Tables']['customers']['Row']
export type CustomerAddress =
  Database['public']['Tables']['customer_addresses']['Row']
export type Collection = Database['public']['Tables']['collections']['Row']
export type Product = Database['public']['Tables']['products']['Row']
export type ProductVariant =
  Database['public']['Tables']['product_variants']['Row']
export type Inventory = Database['public']['Tables']['inventory']['Row']
export type Cart = Database['public']['Tables']['carts']['Row']
export type CartItem = Database['public']['Tables']['cart_items']['Row']
export type CartAbandonmentSend =
  Database['public']['Tables']['cart_abandonment_sends']['Row']
export type Order = Database['public']['Tables']['orders']['Row']
export type OrderItem = Database['public']['Tables']['order_items']['Row']
export type PackingPhotoMessage =
  Database['public']['Tables']['packing_photo_messages']['Row']
export type ReturnedParcelCheckRow =
  Database['public']['Tables']['returned_parcel_checks']['Row']
export type OrderMissingItem =
  Database['public']['Tables']['order_missing_items']['Row']
export type Payment = Database['public']['Tables']['payments']['Row']
export type Shipment = Database['public']['Tables']['shipments']['Row']
export type Return = Database['public']['Tables']['returns']['Row']
export type Discount = Database['public']['Tables']['discounts']['Row']
export type StorefrontSection =
  Database['public']['Tables']['storefront_sections']['Row']
export type CodRestriction =
  Database['public']['Tables']['cod_restrictions']['Row']
export type CodRestrictedCity =
  Database['public']['Tables']['cod_restricted_cities']['Row']
export type Market = Database['public']['Tables']['markets']['Row']
export type MarketCountry =
  Database['public']['Tables']['market_countries']['Row']
/** A market plus the countries it covers — the shape the admin CRUD/UI
 *  actually works with, since a market is meaningless without at least one
 *  country attached. */
export type MarketWithCountries = Market & { countryCodes: string[] }
export type Review = Database['public']['Tables']['reviews']['Row']
export type EmailAutomation =
  Database['public']['Tables']['email_automations']['Row']
export type EmailSend = Database['public']['Tables']['email_sends']['Row']
export type StaffUser = Database['public']['Tables']['staff_users']['Row']
export type ActivityLog = Database['public']['Tables']['activity_logs']['Row']
export type MarketplaceConnection =
  Database['public']['Tables']['marketplace_connections']['Row']
export type MarketplaceProductMapping =
  Database['public']['Tables']['marketplace_product_mappings']['Row']
export type WebhookEvent = Database['public']['Tables']['webhook_events']['Row']
export type ManualExpense =
  Database['public']['Tables']['manual_expenses']['Row']
export type SyncLog = Database['public']['Tables']['sync_logs']['Row']
export type ReturnedItemCheckRow =
  Database['public']['Tables']['returned_item_checks']['Row']

/** A product with its variants attached — the shape most storefront pages need. */
export interface ProductWithVariants extends Product {
  variants: ProductVariant[]
}

/** A variant with enough product context to render in a cart/order line. */
export interface VariantWithProduct extends ProductVariant {
  product: Pick<Product, 'id' | 'slug' | 'name' | 'images'>
}

/** A cart item joined with its variant/product for rendering. */
export interface CartItemWithVariant extends CartItem {
  variant: VariantWithProduct
}

/** Money is always handled in integer cents server-side; this helper types a display pair. */
export interface Money {
  cents: number
  currency: string
}
