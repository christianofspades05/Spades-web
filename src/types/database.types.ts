import type { DiscountBreakdownPart } from '#/lib/discounts/breakdown'
import type {
  TikTokLiveMinute,
  TikTokLiveProduct,
} from '#/server/integrations/marketplaces/tiktok-shop/live-analytics'
import type { LiveSlot } from '#/lib/live-pay/compute'
import type { CreatorTables } from './creators'
import type { LivePlannerTables } from './live-planner'
import type {
  CommunityEventsTables,
  EventRegistrationRow,
} from './community-events'

/**
 * Hand-written mirror of the Supabase schema (see supabase/migrations/0001_init_schema.sql).
 *
 * Once the project has a live Supabase instance, replace this file by running:
 *   npx supabase gen types typescript --project-id <project-ref> > src/types/database.types.ts
 * and re-export the generated `Database` type from here so the rest of the
 * app doesn't need to change its imports.
 */

export type ProductStatus = 'draft' | 'active' | 'archived'
export type ProductBrand = 'spades' | 'ysrael' | 'aspire365'
export type CollectionMatchType = 'all' | 'any'
export type ProductType =
  | 'tee'
  | 'polo'
  | 'hoodie'
  | 'jacket'
  | 'pants'
  | 'shorts'
  | 'accessory'
  | 'other'

export type CartStatus = 'active' | 'converted' | 'abandoned'
export type CustomerAuthProvider = 'email' | 'google'

export type OrderStatus =
  | 'pending_payment'
  | 'paid'
  | 'processing'
  | 'packed'
  | 'shipped'
  | 'delivered'
  | 'cancelled'
  | 'refunded'
  | 'failed'

export type OrderCancellationReason =
  | 'failed_delivery'
  | 'customer_request'
  | 'out_of_stock'
  | 'platform_cancelled'
  | 'payment_expired'

export type OrderSource =
  'storefront' | 'admin' | 'tiktok_shop' | 'shopee' | 'lazada'

/** order_items-shaped snapshot held on a checkout_reservations row until
 *  the Xendit webhook mints real order_items rows from it. */
export interface CheckoutReservationItem {
  variantId: string | null
  productNameSnapshot: string
  variantLabelSnapshot: string | null
  skuSnapshot: string
  unitPriceCents: number
  quantity: number
  lineSubtotalCents: number
  lineDiscountCents: number
  lineTotalCents: number
  chargedProductCents?: number
  chargedDiscountCents?: number
  unitCostCentsSnapshot?: number | null
  /** Affiliate commission rate for this line, set at checkout when an
   *  affiliate code is used (sale vs normal rate — see 0135). */
  creatorCommissionBps?: number | null
  /** Snapshotted at checkout — whether this was reserved against pre-order
   *  stock (reserve_pre_order_stock) rather than real inventory. Determines
   *  whether mintOrderFromReservation can commit_variant_stock for this
   *  line once payment confirms, or must leave it reserved-not-committed
   *  until the pre-order's stock actually arrives (see receivePreOrderStock
   *  in server/admin/pre-orders.ts). */
  isPreOrder: boolean
}

export type ShippingMethod = 'standard' | 'lalamove'

/** Lalamove quotation + dropoff pin captured at checkout time, held on
 *  checkout_reservations/orders until staff books the actual trip (see
 *  bookLalamoveShipment in server/admin/orders.ts) — the checkout-time
 *  quotationId is expired (5-minute validity) by the time that happens, so
 *  it's kept only for audit purposes; booking always fetches a fresh one. */
export interface LalamoveInfo {
  quotationId: string
  pickupStopId: string
  dropoffStopId: string
  dropoffLat: number
  dropoffLng: number
  dropoffAddress: string
  estimatedFeeCents: number
  quotedAt: string
}

export type SyncLogStatus = 'success' | 'failed'

export type PaymentProvider =
  | 'cod'
  | 'gcash'
  | 'paymaya'
  | 'card'
  | 'bank_transfer'
  | 'paypal'
  | 'gift_card'
  | 'other'
export type PaymentStatus =
  | 'pending'
  | 'authorized'
  | 'captured'
  | 'failed'
  | 'refunded'
  | 'partially_refunded'

export type ShipmentStatus =
  | 'pending'
  | 'packed'
  | 'in_transit'
  | 'out_for_delivery'
  | 'delivered'
  | 'failed'
  | 'returned_to_sender'

export type ReturnStatus =
  'requested' | 'approved' | 'rejected' | 'received' | 'refunded'

export type DiscountType =
  | 'percentage'
  | 'fixed_amount'
  | 'free_shipping'
  /** Free item of the customer's choice — see 0132_free_gift_discounts.sql. */
  | 'free_gift'
export type CommunityFitSource =
  'admin' | 'customer_upload' | 'review' | 'instagram'
export type CommunityFitStatus = 'pending' | 'approved' | 'rejected'
export type CommunityFitBodyType = 'slim' | 'average' | 'athletic' | 'broad'
export type CommunityFitFeedback = 'runs_small' | 'true_to_size' | 'runs_big'
export type DiscountKind = 'code' | 'automatic'
export type DiscountScope = 'all' | 'collection' | 'product' | 'variant'
export type CodRestrictionScope = 'collection' | 'product'
export type ReviewStatus = 'pending' | 'approved' | 'rejected'

export type EmailAutomationEventType =
  | 'welcome'
  | 'abandoned_cart'
  | 'post_purchase_review'
  | 'birthday'
  | 'second_purchase'

export type EmailBlockType =
  | 'header_image'
  | 'heading'
  | 'text'
  | 'button'
  | 'discount_code'
  | 'cart_items'
  | 'order_items'
  | 'footer'

/** One content block in an email_automations.blocks array. Loosely typed
 *  (every field optional) rather than a strict discriminated union, same
 *  reasoning as storefront_sections: which fields apply depends on `type`,
 *  and that's enforced at the app layer (see
 *  lib/validation/admin/email-automations.ts), not in this type. The
 *  discount_code/footer block types carry no extra fields — the discount's
 *  actual code/value is resolved from the automation's discount_id at send
 *  time, and the footer is always a fixed unsubscribe line.
 *  cart_items/order_items carry no fields either — a positionable
 *  placeholder for that event's per-recipient item list, which varies per
 *  send and is never stored on the automation itself (see
 *  lib/email/blocks.ts's renderEmailBlocks). */
export interface EmailBlock {
  type: EmailBlockType
  /** header_image */
  imageUrl?: string
  /** heading, text */
  text?: string
  /** button */
  buttonLabel?: string
  buttonUrl?: string
}

export type StaffPayType = 'hourly' | 'monthly'
export type AttendanceSource = 'self' | 'manual'
export type AttendanceDayMarkKind = 'holiday' | 'leave'
export type PayrollPeriodStatus = 'draft' | 'finalized' | 'paid'

export type StaffRole =
  'super_admin' | 'admin' | 'manager' | 'packer' | 'support'

export type InventoryMovementType =
  | 'purchase_in'
  | 'sale_reserved'
  | 'sale_committed'
  | 'sale_released'
  | 'return_in'
  | 'adjustment'
  | 'marketplace_sync'

export type MarketplaceName = 'tiktok_shop' | 'shopee' | 'lazada' | 'other'

export type StorefrontSectionType =
  'hero' | 'tagline' | 'image' | 'video' | 'product_grid'

export type StorefrontPage = 'home' | 'about'
export type MarketplaceConnectionStatus =
  'active' | 'expired' | 'revoked' | 'error'
export type MarketplaceSyncStatus = 'synced' | 'pending' | 'error'

export type WebhookSource =
  'payment_provider' | 'tiktok_shop' | 'shopee' | 'shipmate' | 'other'
export type WebhookStatus = 'received' | 'processing' | 'processed' | 'failed'

export type ActivityActorType = 'staff' | 'customer' | 'system' | 'webhook'

export interface Database {
  public: {
    Tables: CreatorTables &
      LivePlannerTables &
      CommunityEventsTables & {
        customers: {
          Row: {
            id: string
            auth_user_id: string | null
            email: string
            phone: string | null
            full_name: string | null
            is_guest: boolean
            marketing_opt_in: boolean
            successful_orders_count: number
            cancelled_orders_count: number
            failed_delivery_count: number
            return_count: number
            is_high_risk: boolean
            cod_blocked: boolean
            risk_notes: string | null
            auth_provider: CustomerAuthProvider | null
            google_id: string | null
            phone_number: string | null
            email_verified: boolean
            phone_verified: boolean
            last_login_at: string | null
            imported_total_spent_cents: number | null
            imported_source: string | null
            date_of_birth: string | null
            birth_month: number | null
            birth_day: number | null
            welcome_emailed_at: string | null
            birthday_last_emailed_at: string | null
            /** 2nd-purchase email sent (0155); null = never. */
            second_purchase_emailed_at: string | null
            created_at: string
            updated_at: string
          }
          Insert: Partial<Database['public']['Tables']['customers']['Row']> & {
            email: string
          }
          Update: Partial<Database['public']['Tables']['customers']['Row']>
          Relationships: []
        }
        customer_addresses: {
          Row: {
            id: string
            customer_id: string
            label: string | null
            recipient_name: string
            phone: string
            region: string
            province: string
            city: string
            barangay: string
            postal_code: string | null
            address_line1: string
            address_line2: string | null
            landmark: string | null
            is_default_shipping: boolean
            is_default_billing: boolean
            created_at: string
            updated_at: string
          }
          Insert: Partial<
            Database['public']['Tables']['customer_addresses']['Row']
          > & {
            customer_id: string
            recipient_name: string
            phone: string
            region: string
            province: string
            city: string
            barangay: string
            address_line1: string
          }
          Update: Partial<
            Database['public']['Tables']['customer_addresses']['Row']
          >
          Relationships: []
        }
        collections: {
          Row: {
            id: string
            slug: string
            name: string
            description: string | null
            image_url: string | null
            is_active: boolean
            sort_order: number
            hide_out_of_stock_products: boolean
            match_type: CollectionMatchType
            rules: unknown
            sort_by: string
            max_products: number | null
            brand: ProductBrand
            created_at: string
            updated_at: string
          }
          Insert: Partial<
            Database['public']['Tables']['collections']['Row']
          > & {
            slug: string
            name: string
          }
          Update: Partial<Database['public']['Tables']['collections']['Row']>
          Relationships: []
        }
        storefront_sections: {
          Row: {
            id: string
            type: StorefrontSectionType
            page: StorefrontPage
            brand: string
            sort_order: number
            is_active: boolean
            title: string | null
            title_ja: string | null
            title_ko: string | null
            title_zh: string | null
            subtitle: string | null
            subtitle_ja: string | null
            subtitle_ko: string | null
            subtitle_zh: string | null
            media_url: string | null
            link_url: string | null
            collection_id: string | null
            created_at: string
            updated_at: string
          }
          Insert: Partial<
            Database['public']['Tables']['storefront_sections']['Row']
          > & {
            type: StorefrontSectionType
          }
          Update: Partial<
            Database['public']['Tables']['storefront_sections']['Row']
          >
          Relationships: []
        }
        payroll_employees: {
          Row: {
            id: string
            full_name: string
            staff_user_id: string | null
            is_active: boolean
            holiday_pay: boolean
            created_at: string
            updated_at: string
          }
          Insert: Partial<
            Database['public']['Tables']['payroll_employees']['Row']
          > & {
            full_name: string
          }
          Update: Partial<
            Database['public']['Tables']['payroll_employees']['Row']
          >
          Relationships: []
        }
        staff_pay_profiles: {
          Row: {
            id: string
            employee_id: string
            pay_type: StaffPayType
            hourly_rate_cents: number | null
            monthly_salary_cents: number | null
            work_days_per_week: number
            rest_days: number[]
            scheduled_start: string | null
            scheduled_hours_per_day: number
            unpaid_break_minutes: number
            late_grace_minutes: number
            deduct_lates: boolean
            overtime_enabled: boolean
            overtime_multiplier: number
            effective_from: string
            effective_to: string | null
            created_at: string
            updated_at: string
          }
          Insert: Partial<
            Database['public']['Tables']['staff_pay_profiles']['Row']
          > & {
            employee_id: string
            pay_type: StaffPayType
            effective_from: string
          }
          Update: Partial<
            Database['public']['Tables']['staff_pay_profiles']['Row']
          >
          Relationships: []
        }
        attendance_logs: {
          Row: {
            id: string
            employee_id: string
            clock_in_at: string
            clock_out_at: string | null
            work_date: string
            break_minutes: number | null
            source: AttendanceSource
            note: string | null
            edited_by: string | null
            flagged: boolean
            clock_in_photo_path: string | null
            clock_out_photo_path: string | null
            break_started_at: string | null
            created_at: string
            updated_at: string
          }
          Insert: Partial<
            Database['public']['Tables']['attendance_logs']['Row']
          > & {
            employee_id: string
            clock_in_at: string
          }
          Update: Partial<
            Database['public']['Tables']['attendance_logs']['Row']
          >
          Relationships: []
        }
        attendance_day_marks: {
          Row: {
            id: string
            employee_id: string | null
            mark_date: string
            kind: AttendanceDayMarkKind
            note: string | null
            paid_hours: number
            premium_percent: number
            created_at: string
          }
          Insert: Partial<
            Database['public']['Tables']['attendance_day_marks']['Row']
          > & {
            mark_date: string
            kind: AttendanceDayMarkKind
          }
          Update: Partial<
            Database['public']['Tables']['attendance_day_marks']['Row']
          >
          Relationships: []
        }
        payroll_periods: {
          Row: {
            id: string
            start_date: string
            end_date: string
            status: PayrollPeriodStatus
            computed_at: string | null
            finalized_at: string | null
            finalized_by: string | null
            paid_at: string | null
            created_at: string
            updated_at: string
          }
          Insert: Partial<
            Database['public']['Tables']['payroll_periods']['Row']
          > & {
            start_date: string
            end_date: string
          }
          Update: Partial<
            Database['public']['Tables']['payroll_periods']['Row']
          >
          Relationships: []
        }
        payroll_items: {
          Row: {
            id: string
            period_id: string
            employee_id: string
            pay_type: StaffPayType
            rate_snapshot_cents: number
            days_worked: number
            regular_hours: number
            overtime_hours: number
            late_minutes: number
            undertime_minutes: number
            absent_days: number
            base_pay_cents: number
            overtime_pay_cents: number
            holiday_pay_cents: number
            late_deduction_cents: number
            undertime_deduction_cents: number
            absence_deduction_cents: number
            adjustments: Array<{ label: string; amount_cents: number }>
            gross_pay_cents: number
            net_pay_cents: number
            notes: string | null
            created_at: string
            updated_at: string
          }
          Insert: Partial<
            Database['public']['Tables']['payroll_items']['Row']
          > & {
            period_id: string
            employee_id: string
            pay_type: StaffPayType
            rate_snapshot_cents: number
          }
          Update: Partial<Database['public']['Tables']['payroll_items']['Row']>
          Relationships: []
        }
        community_fits: {
          Row: {
            id: string
            /** null for customer uploads (no Instagram post). */
            instagram_url: string | null
            image_url: string
            /** Instagram @handle without the @ — optional for uploads. */
            handle: string | null
            sort_order: number
            is_active: boolean
            created_at: string
            updated_at: string
            /** See 0144_community_fit_uploads.sql. */
            source: CommunityFitSource
            status: CommunityFitStatus
            extra_image_urls: string[]
            customer_id: string | null
            uploader_name: string | null
            uploader_email: string | null
            uploader_ip_hash: string | null
            order_id: string | null
            verified_buyer: boolean
            height_cm: number | null
            weight_kg: number | null
            body_type: CommunityFitBodyType | null
            size_worn: string | null
            fit_feedback: CommunityFitFeedback | null
            caption: string | null
            consent_at: string | null
            rejected_reason: string | null
            approved_by: string | null
            approved_at: string | null
            featured: boolean
            reward_sent_at: string | null
            reward_discount_id: string | null
          }
          Insert: Partial<
            Database['public']['Tables']['community_fits']['Row']
          > & {
            image_url: string
          }
          Update: Partial<Database['public']['Tables']['community_fits']['Row']>
          Relationships: []
        }
        order_call_attempts: {
          Row: {
            id: string
            order_id: string
            created_by: string | null
            note: string | null
            created_at: string
          }
          Insert: Partial<
            Database['public']['Tables']['order_call_attempts']['Row']
          > & {
            order_id: string
          }
          Update: Partial<
            Database['public']['Tables']['order_call_attempts']['Row']
          >
          Relationships: []
        }
        community_fit_reward_settings: {
          Row: {
            id: boolean
            enabled: boolean
            amount_cents: number
            min_spend_cents: number
            valid_days: number
            updated_at: string
          }
          Insert: Partial<
            Database['public']['Tables']['community_fit_reward_settings']['Row']
          >
          Update: Partial<
            Database['public']['Tables']['community_fit_reward_settings']['Row']
          >
          Relationships: []
        }
        community_fit_products: {
          Row: {
            fit_id: string
            product_id: string
            sort_order: number
          }
          Insert: Partial<
            Database['public']['Tables']['community_fit_products']['Row']
          > & {
            fit_id: string
            product_id: string
          }
          Update: Partial<
            Database['public']['Tables']['community_fit_products']['Row']
          >
          Relationships: []
        }
        storefront_experiments: {
          Row: {
            key: string
            is_killed: boolean
            updated_at: string
            updated_by: string | null
          }
          Insert: Partial<
            Database['public']['Tables']['storefront_experiments']['Row']
          > & {
            key: string
          }
          Update: Partial<
            Database['public']['Tables']['storefront_experiments']['Row']
          >
          Relationships: []
        }
        storefront_maintenance_mode: {
          Row: {
            brand: ProductBrand
            is_active: boolean
            updated_at: string
          }
          Insert: Partial<
            Database['public']['Tables']['storefront_maintenance_mode']['Row']
          > & {
            brand: ProductBrand
          }
          Update: Partial<
            Database['public']['Tables']['storefront_maintenance_mode']['Row']
          >
          Relationships: []
        }
        storefront_seasonal_theme: {
          Row: {
            brand: ProductBrand
            mode: 'default' | 'christmas' | 'scheduled'
            schedule_start: string | null
            schedule_end: string | null
            announcement_enabled: boolean
            announcement_text: string
            announcement_after_text: string
            delivery_cutoff: string | null
            snow_enabled: boolean
            gift_section_title: string
            gift_collection_id: string | null
            updated_at: string
          }
          Insert: Partial<
            Database['public']['Tables']['storefront_seasonal_theme']['Row']
          > & {
            brand: ProductBrand
          }
          Update: Partial<
            Database['public']['Tables']['storefront_seasonal_theme']['Row']
          >
          Relationships: []
        }
        storefront_banner: {
          Row: {
            id: string
            brand: ProductBrand
            text: string
            text_ja: string | null
            text_ko: string | null
            text_zh: string | null
            is_active: boolean
            sort_order: number
            updated_at: string
          }
          Insert: Partial<
            Database['public']['Tables']['storefront_banner']['Row']
          > & {
            brand: ProductBrand
          }
          Update: Partial<
            Database['public']['Tables']['storefront_banner']['Row']
          >
          Relationships: []
        }
        products: {
          Row: {
            id: string
            slug: string
            name: string
            name_search: string
            description: string | null
            description_ja: string | null
            description_ko: string | null
            description_zh: string | null
            product_type: ProductType
            status: ProductStatus
            brand: ProductBrand
            images: string[]
            tags: string[]
            seo_title: string | null
            seo_description: string | null
            created_at: string
            updated_at: string
          }
          Insert: Partial<Database['public']['Tables']['products']['Row']> & {
            slug: string
            name: string
          }
          Update: Partial<Database['public']['Tables']['products']['Row']>
          Relationships: []
        }
        product_variants: {
          Row: {
            id: string
            product_id: string
            sku: string | null
            size: string | null
            color: string | null
            style: string | null
            price_cents: number
            compare_at_price_cents: number | null
            cost_cents: number | null
            /** Manufacturing cost from the staff's other (sister) company,
             *  "AB" — see 0099_ab_cost.sql. Distinct from cost_cents (what
             *  Spades pays AB / books as its own COGS); AB Profit =
             *  cost_cents - ab_cost_cents. Null for a product not
             *  AB-manufactured. */
            ab_cost_cents: number | null
            weight_grams: number | null
            barcode: string | null
            is_active: boolean
            sort_order: number
            is_pre_order: boolean
            pre_order_arrival_note: string | null
            pre_order_quantity: number
            pre_order_reserved: number
            pre_order_available: number
            created_at: string
            updated_at: string
          }
          Insert: Partial<
            Database['public']['Tables']['product_variants']['Row']
          > & {
            product_id: string
            price_cents: number
          }
          Update: Partial<
            Database['public']['Tables']['product_variants']['Row']
          >
          Relationships: [
            {
              foreignKeyName: 'product_variants_product_id_fkey'
              columns: ['product_id']
              isOneToOne: false
              referencedRelation: 'products'
              referencedColumns: ['id']
            },
          ]
        }
        product_collections: {
          Row: {
            product_id: string
            collection_id: string
            sort_order: number
          }
          Insert: Database['public']['Tables']['product_collections']['Row']
          Update: Partial<
            Database['public']['Tables']['product_collections']['Row']
          >
          Relationships: []
        }
        inventory: {
          Row: {
            id: string
            variant_id: string
            location_code: string
            quantity_on_hand: number
            quantity_reserved: number
            quantity_available: number
            low_stock_threshold: number
            updated_at: string
          }
          Insert: Partial<Database['public']['Tables']['inventory']['Row']> & {
            variant_id: string
          }
          Update: Partial<Database['public']['Tables']['inventory']['Row']>
          Relationships: [
            {
              foreignKeyName: 'inventory_variant_id_fkey'
              columns: ['variant_id']
              isOneToOne: false
              referencedRelation: 'product_variants'
              referencedColumns: ['id']
            },
          ]
        }
        variant_stock_recounts: {
          Row: {
            variant_id: string
            recounted_quantity_available: number
            recounted_at: string
            staff_user_id: string | null
          }
          Insert: Partial<
            Database['public']['Tables']['variant_stock_recounts']['Row']
          > & {
            variant_id: string
            recounted_quantity_available: number
          }
          Update: Partial<
            Database['public']['Tables']['variant_stock_recounts']['Row']
          >
          Relationships: [
            {
              foreignKeyName: 'variant_stock_recounts_variant_id_fkey'
              columns: ['variant_id']
              isOneToOne: true
              referencedRelation: 'product_variants'
              referencedColumns: ['id']
            },
            {
              foreignKeyName: 'variant_stock_recounts_staff_user_id_fkey'
              columns: ['staff_user_id']
              isOneToOne: false
              referencedRelation: 'staff_users'
              referencedColumns: ['id']
            },
          ]
        }
        inventory_movements: {
          Row: {
            id: string
            variant_id: string
            location_code: string
            movement_type: InventoryMovementType
            quantity_delta: number
            reference_type: string | null
            reference_id: string | null
            note: string | null
            created_by: string | null
            created_at: string
            /** Staff-settable backdate for a restock — see the Restock
             *  feature's own comments (server/admin/products.ts). Null for
             *  every other movement type and for restocks logged before this
             *  column existed. */
            occurred_at: string | null
          }
          Insert: Partial<
            Database['public']['Tables']['inventory_movements']['Row']
          > & {
            variant_id: string
            movement_type: InventoryMovementType
            quantity_delta: number
          }
          Update: Partial<
            Database['public']['Tables']['inventory_movements']['Row']
          >
          Relationships: []
        }
        carts: {
          Row: {
            id: string
            customer_id: string | null
            session_token: string | null
            status: CartStatus
            currency: string
            discount_id: string | null
            email: string | null
            recovery_token: string | null
            unsubscribe_token: string | null
            abandoned_cart_discount_id: string | null
            /** The customer's free-gift pick — see 0132_free_gift_discounts.sql. */
            free_gift_variant_id: string | null
            created_at: string
            updated_at: string
            expires_at: string | null
          }
          Insert: Partial<Database['public']['Tables']['carts']['Row']>
          Update: Partial<Database['public']['Tables']['carts']['Row']>
          Relationships: []
        }
        cart_abandonment_sends: {
          Row: {
            id: string
            cart_id: string
            email_automation_id: string
            sent_at: string
          }
          Insert: Partial<
            Database['public']['Tables']['cart_abandonment_sends']['Row']
          > & { cart_id: string; email_automation_id: string }
          Update: Partial<
            Database['public']['Tables']['cart_abandonment_sends']['Row']
          >
          Relationships: []
        }
        email_unsubscribes: {
          Row: {
            email: string
            created_at: string
          }
          Insert: Partial<
            Database['public']['Tables']['email_unsubscribes']['Row']
          > & { email: string }
          Update: Partial<
            Database['public']['Tables']['email_unsubscribes']['Row']
          >
          Relationships: []
        }
        cart_items: {
          Row: {
            id: string
            cart_id: string
            variant_id: string
            quantity: number
            price_cents_snapshot: number
            created_at: string
            updated_at: string
          }
          Insert: Partial<Database['public']['Tables']['cart_items']['Row']> & {
            cart_id: string
            variant_id: string
            quantity: number
            price_cents_snapshot: number
          }
          Update: Partial<Database['public']['Tables']['cart_items']['Row']>
          Relationships: [
            {
              foreignKeyName: 'cart_items_variant_id_fkey'
              columns: ['variant_id']
              isOneToOne: false
              referencedRelation: 'product_variants'
              referencedColumns: ['id']
            },
          ]
        }
        orders: {
          Row: {
            id: string
            order_number: string
            customer_id: string
            status: OrderStatus
            source: OrderSource
            external_order_id: string | null
            platform_order_data: Record<string, unknown> | null
            ab_card_sizes: 'A' | 'B' | null
            subtotal_cents: number
            discount_cents: number
            shipping_cents: number
            tax_cents: number
            total_cents: number
            platform_fees_cents: number
            platform_fee_breakdown: { label: string; amountCents: number }[]
            platform_discount_cents: number
            currency: string
            brand: string
            market_markup_percent: number | null
            discount_id: string | null
            /** Per-discount lines saved at checkout (null on older orders). */
            discount_breakdown: DiscountBreakdownPart[] | null
            shipping_address: Record<string, unknown>
            billing_address: Record<string, unknown> | null
            is_cod: boolean
            has_shipment: boolean
            shipping_method: ShippingMethod
            lalamove_info: LalamoveInfo | null
            cod_eligibility_reason: string | null
            requires_partial_payment: boolean
            has_pre_order_items: boolean
            pre_order_ready_at: string | null
            risk_score: number | null
            placed_at: string
            cancelled_at: string | null
            cancellation_reason: OrderCancellationReason | null
            cancellation_detail: string | null
            /** Set while the order is on the admin To Call list (0146). */
            call_needed_since: string | null
            /** Set while a platform-cancelled parcel awaits staff restock (0161). */
            restock_pending_since: string | null
            call_reason: string | null
            notes: string | null
            customer_notes: string | null
            fbclid: string | null
            /** Creator ?ref= link code from the shopper's cookie (0138). */
            creator_ref_code: string | null
            /** Part of total_cents paid with a gift card (0149). */
            gift_card_cents: number
            ad_campaign_name: string | null
            review_requested_at: string | null
            review_request_sent: boolean
            review_token: string | null
            review_token_expires_at: string | null
            review_token_used_at: string | null
            created_at: string
            updated_at: string
          }
          Insert: Partial<Database['public']['Tables']['orders']['Row']> & {
            customer_id: string
            shipping_address: Record<string, unknown>
          }
          Update: Partial<Database['public']['Tables']['orders']['Row']>
          Relationships: [
            {
              foreignKeyName: 'orders_customer_id_fkey'
              columns: ['customer_id']
              isOneToOne: false
              referencedRelation: 'customers'
              referencedColumns: ['id']
            },
          ]
        }
        order_items: {
          Row: {
            id: string
            order_id: string
            variant_id: string | null
            product_name_snapshot: string
            variant_label_snapshot: string | null
            sku_snapshot: string
            unit_price_cents: number
            quantity: number
            line_subtotal_cents: number
            line_discount_cents: number
            line_total_cents: number
            charged_product_cents: number | null
            charged_discount_cents: number | null
            unit_cost_cents_snapshot: number | null
            /** Affiliate commission rate for this line (0135). */
            creator_commission_bps: number | null
            external_variant_id: string | null
            is_pre_order: boolean
            pre_order_stock_arrived_at: string | null
            /** Units the courier actually brought back on a failed
             *  delivery (0154); null = never checked. */
            returned_quantity: number | null
            /** Marketplace import couldn't take stock (0157); never restock it. */
            stock_commit_failed: boolean
            created_at: string
          }
          Insert: Partial<
            Database['public']['Tables']['order_items']['Row']
          > & {
            order_id: string
            product_name_snapshot: string
            sku_snapshot: string
            unit_price_cents: number
            quantity: number
            line_subtotal_cents: number
            line_total_cents: number
          }
          Update: Partial<Database['public']['Tables']['order_items']['Row']>
          Relationships: [
            {
              foreignKeyName: 'order_items_order_id_fkey'
              columns: ['order_id']
              isOneToOne: false
              referencedRelation: 'orders'
              referencedColumns: ['id']
            },
          ]
        }
        checkout_reservations: {
          Row: {
            id: string
            ab_card_sizes: 'A' | 'B' | null
            customer_id: string
            cart_id: string
            brand: string
            currency: string
            subtotal_cents: number
            discount_cents: number
            shipping_cents: number
            total_cents: number
            discount_id: string | null
            discount_breakdown: DiscountBreakdownPart[] | null
            market_markup_percent: number | null
            shipping_address: Record<string, unknown>
            items: CheckoutReservationItem[]
            shipping_method: ShippingMethod
            lalamove_info: LalamoveInfo | null
            customer_notes: string | null
            fbclid: string | null
            /** Creator ?ref= link code from the shopper's cookie (0138). */
            creator_ref_code: string | null
            /** Part of total_cents paid with a gift card (0149). */
            gift_card_cents: number
            ad_campaign_name: string | null
            xendit_invoice_id: string | null
            paypal_order_id: string | null
            created_at: string
            released_at: string | null
          }
          Insert: Partial<
            Database['public']['Tables']['checkout_reservations']['Row']
          > & {
            customer_id: string
            cart_id: string
            brand: string
            currency: string
            subtotal_cents: number
            discount_cents: number
            shipping_cents: number
            total_cents: number
            shipping_address: Record<string, unknown>
            items: CheckoutReservationItem[]
          }
          Update: Partial<
            Database['public']['Tables']['checkout_reservations']['Row']
          >
          Relationships: []
        }
        gift_cards: {
          Row: {
            id: string
            code: string
            initial_cents: number
            balance_cents: number
            status: 'active' | 'disabled'
            recipient_name: string | null
            note: string | null
            created_by: string | null
            created_at: string
            disabled_at: string | null
            disabled_by: string | null
            updated_at: string
          }
          Insert: Partial<Database['public']['Tables']['gift_cards']['Row']> & {
            code: string
            initial_cents: number
            balance_cents: number
          }
          Update: Partial<Database['public']['Tables']['gift_cards']['Row']>
          Relationships: []
        }
        gift_card_redemptions: {
          Row: {
            id: string
            gift_card_id: string
            amount_cents: number
            debited_cents: number
            status: 'held' | 'captured' | 'released' | 'restored'
            reservation_id: string | null
            order_id: string | null
            shortfall_cents: number
            created_at: string
            captured_at: string | null
            released_at: string | null
            restored_at: string | null
          }
          Insert: Partial<
            Database['public']['Tables']['gift_card_redemptions']['Row']
          > & {
            gift_card_id: string
            amount_cents: number
            debited_cents: number
          }
          Update: Partial<
            Database['public']['Tables']['gift_card_redemptions']['Row']
          >
          Relationships: []
        }
        gift_card_purchases: {
          Row: {
            id: string
            amount_cents: number
            buyer_name: string
            buyer_email: string
            recipient_name: string | null
            recipient_email: string | null
            message: string | null
            status: 'pending' | 'paid' | 'expired'
            xendit_payment_id: string | null
            payment_provider: PaymentProvider | null
            provider_reference: string | null
            gift_card_id: string | null
            email_sent_at: string | null
            created_at: string
            paid_at: string | null
            expired_at: string | null
          }
          Insert: Partial<
            Database['public']['Tables']['gift_card_purchases']['Row']
          > & {
            amount_cents: number
            buyer_name: string
            buyer_email: string
          }
          Update: Partial<
            Database['public']['Tables']['gift_card_purchases']['Row']
          >
          Relationships: []
        }
        /** Units missing from a returned (failed-delivery) parcel, one row
         *  per order line (0158). Never affects inventory. */
        order_missing_items: {
          Row: {
            id: string
            order_id: string
            order_item_id: string
            variant_id: string | null
            quantity_missing: number
            note: string | null
            /** Already raised with the courier/3PL. */
            reported: boolean
            reported_at: string | null
            reported_by: string | null
            created_by: string | null
            created_at: string
            updated_at: string
          }
          Insert: Partial<
            Database['public']['Tables']['order_missing_items']['Row']
          > & {
            order_id: string
            order_item_id: string
            quantity_missing: number
          }
          Update: Partial<
            Database['public']['Tables']['order_missing_items']['Row']
          >
          Relationships: [
            {
              foreignKeyName: 'order_missing_items_order_id_fkey'
              columns: ['order_id']
              isOneToOne: false
              referencedRelation: 'orders'
              referencedColumns: ['id']
            },
            {
              foreignKeyName: 'order_missing_items_order_item_id_fkey'
              columns: ['order_item_id']
              isOneToOne: true
              referencedRelation: 'order_items'
              referencedColumns: ['id']
            },
          ]
        }
        /** Packing photo sent to a TikTok buyer, one row per order (0163). */
        delivery_problems: {
          Row: {
            key: string
            order_id: string | null
            kind: string
            message: string
            first_seen_at: string
            notified_at: string | null
            resolved_at: string | null
          }
          Insert: Partial<
            Database['public']['Tables']['delivery_problems']['Row']
          > & {
            key: string
            kind: string
            message: string
          }
          Update: Partial<
            Database['public']['Tables']['delivery_problems']['Row']
          >
          Relationships: [
            {
              foreignKeyName: 'delivery_problems_order_id_fkey'
              columns: ['order_id']
              isOneToOne: false
              referencedRelation: 'orders'
              referencedColumns: ['id']
            },
          ]
        }
        packing_photo_messages: {
          Row: {
            id: string
            order_id: string
            status: 'sending' | 'sent' | 'failed'
            text_message_id: string | null
            image_message_id: string | null
            error: string | null
            attempted_at: string
            sent_at: string | null
            created_at: string
          }
          Insert: Partial<
            Database['public']['Tables']['packing_photo_messages']['Row']
          > & {
            order_id: string
            status: 'sending' | 'sent' | 'failed'
          }
          Update: Partial<
            Database['public']['Tables']['packing_photo_messages']['Row']
          >
          Relationships: [
            {
              foreignKeyName: 'packing_photo_messages_order_id_fkey'
              columns: ['order_id']
              isOneToOne: true
              referencedRelation: 'orders'
              referencedColumns: ['id']
            },
          ]
        }
        live_sellers: {
          Row: {
            id: string
            full_name: string
            is_active: boolean
            holiday_pay: boolean
            created_at: string
          }
          Insert: Partial<
            Database['public']['Tables']['live_sellers']['Row']
          > & {
            full_name: string
          }
          Update: Partial<Database['public']['Tables']['live_sellers']['Row']>
          Relationships: []
        }
        live_holidays: {
          Row: {
            id: string
            holiday_date: string
            name: string
            paid_if_off: boolean
            premium_percent: number
            created_at: string
          }
          Insert: Partial<
            Database['public']['Tables']['live_holidays']['Row']
          > & {
            holiday_date: string
            name: string
          }
          Update: Partial<Database['public']['Tables']['live_holidays']['Row']>
          Relationships: []
        }
        live_session_sellers: {
          Row: {
            session: string
            effective_from: string
            seller_id: string | null
            created_at: string
          }
          Insert: Partial<
            Database['public']['Tables']['live_session_sellers']['Row']
          > & {
            session: string
            effective_from: string
          }
          Update: Partial<
            Database['public']['Tables']['live_session_sellers']['Row']
          >
          Relationships: []
        }
        live_slot_changes: {
          Row: {
            slot_key: string
            slot_date: string
            seller_set: boolean
            seller_id: string | null
            hours: number | null
            updated_by: string | null
            updated_at: string
          }
          Insert: Partial<
            Database['public']['Tables']['live_slot_changes']['Row']
          > & {
            slot_key: string
            slot_date: string
          }
          Update: Partial<
            Database['public']['Tables']['live_slot_changes']['Row']
          >
          Relationships: []
        }
        live_paid_slots: {
          Row: {
            slot_key: string
            slot_date: string
            seller_id: string
            pay_cents: number
            slot: LiveSlot
            paid_at: string
            paid_by: string | null
          }
          Insert: Partial<
            Database['public']['Tables']['live_paid_slots']['Row']
          > & {
            slot_key: string
            slot_date: string
            seller_id: string
            pay_cents: number
            slot: LiveSlot
          }
          Update: Partial<
            Database['public']['Tables']['live_paid_slots']['Row']
          >
          Relationships: []
        }
        tiktok_lives: {
          Row: {
            live_id: string
            username: string
            title: string
            started_at: string
            ended_at: string | null
            gmv_cents: number
            orders: number
            items_sold: number
            customers: number
            viewers: number
            views: number
            avg_view_seconds: number
            likes: number
            comments: number
            shares: number
            new_followers: number
            product_impressions: number
            product_clicks: number
            products: TikTokLiveProduct[] | null
            timeline: TikTokLiveMinute[] | null
            details_synced_at: string | null
            synced_at: string
          }
          Insert: Partial<
            Database['public']['Tables']['tiktok_lives']['Row']
          > & {
            live_id: string
            username: string
            started_at: string
          }
          Update: Partial<Database['public']['Tables']['tiktok_lives']['Row']>
          Relationships: []
        }
        returned_parcel_checks: {
          Row: {
            id: string
            order_id: string
            kind: 'buyer_return' | 'rts'
            /** null = not checked yet (still missing). */
            outcome:
              'received' | 'missing_items' | 'wrong_items' | 'no_parcel' | null
            note: string | null
            checked_at: string | null
            checked_by: string | null
            updated_by: string | null
            created_at: string
            updated_at: string
          }
          Insert: Partial<
            Database['public']['Tables']['returned_parcel_checks']['Row']
          > & {
            order_id: string
            kind: 'buyer_return' | 'rts'
          }
          Update: Partial<
            Database['public']['Tables']['returned_parcel_checks']['Row']
          >
          Relationships: [
            {
              foreignKeyName: 'returned_parcel_checks_order_id_fkey'
              columns: ['order_id']
              isOneToOne: false
              referencedRelation: 'orders'
              referencedColumns: ['id']
            },
          ]
        }
        returned_item_checks: {
          Row: {
            id: string
            order_id: string
            kind: 'buyer_return' | 'rts'
            order_item_id: string
            outcome: 'received' | 'missing' | 'wrong'
            quantity_received: number
            restocked_quantity: number
            note: string | null
            checked_by: string | null
            checked_at: string
            reported: boolean
            reported_at: string | null
            reported_by: string | null
          }
          Insert: Partial<
            Database['public']['Tables']['returned_item_checks']['Row']
          > & {
            order_id: string
            kind: 'buyer_return' | 'rts'
            order_item_id: string
            outcome: 'received' | 'missing' | 'wrong'
            quantity_received: number
          }
          Update: Partial<
            Database['public']['Tables']['returned_item_checks']['Row']
          >
          Relationships: []
        }
        returned_parcel_scans: {
          Row: {
            order_id: string
            tracking_number: string
            scanned_by: string | null
            scanned_at: string
          }
          Insert: Partial<
            Database['public']['Tables']['returned_parcel_scans']['Row']
          > & {
            order_id: string
            tracking_number: string
          }
          Update: Partial<
            Database['public']['Tables']['returned_parcel_scans']['Row']
          >
          Relationships: []
        }
        returned_parcel_videos: {
          Row: {
            id: string
            order_id: string
            kind: 'buyer_return' | 'rts'
            tracking_number: string | null
            storage_path: string
            mime_type: string
            size_bytes: number
            duration_seconds: number
            started_at: string
            recorded_by: string | null
            created_at: string
            deleted_at: string | null
          }
          Insert: Partial<
            Database['public']['Tables']['returned_parcel_videos']['Row']
          > & {
            order_id: string
            kind: 'buyer_return' | 'rts'
            storage_path: string
            mime_type: string
            size_bytes: number
            duration_seconds: number
            started_at: string
          }
          Update: Partial<
            Database['public']['Tables']['returned_parcel_videos']['Row']
          >
          Relationships: []
        }
        payments: {
          Row: {
            id: string
            order_id: string
            provider: PaymentProvider
            provider_reference: string | null
            idempotency_key: string
            status: PaymentStatus
            amount_cents: number
            is_partial: boolean
            raw_payload: Record<string, unknown> | null
            captured_at: string | null
            created_at: string
            updated_at: string
            charged_currency: string | null
            charged_amount_cents: number | null
            fx_rate_to_php: number | null
          }
          Insert: Partial<Database['public']['Tables']['payments']['Row']> & {
            order_id: string
            provider: PaymentProvider
            idempotency_key: string
            amount_cents: number
          }
          Update: Partial<Database['public']['Tables']['payments']['Row']>
          Relationships: []
        }
        shipments: {
          Row: {
            id: string
            order_id: string
            carrier: string | null
            tracking_number: string | null
            tracking_url: string | null
            status: ShipmentStatus
            packed_by: string | null
            label_url: string | null
            pickup_photo_url: string | null
            raw_payload: Record<string, unknown> | null
            shipped_at: string | null
            delivered_at: string | null
            created_at: string
            updated_at: string
          }
          Insert: Partial<Database['public']['Tables']['shipments']['Row']> & {
            order_id: string
          }
          Update: Partial<Database['public']['Tables']['shipments']['Row']>
          Relationships: []
        }
        returns: {
          Row: {
            id: string
            order_id: string
            order_item_id: string | null
            customer_id: string
            reason: string
            status: ReturnStatus
            quantity: number
            refund_amount_cents: number | null
            resolution_notes: string | null
            requested_at: string
            resolved_at: string | null
            external_return_id: string | null
            /** Buyer's return parcel waybill (TikTok Shop), see 0162. */
            return_tracking_number: string | null
            return_carrier: string | null
            created_at: string
            updated_at: string
          }
          Insert: Partial<Database['public']['Tables']['returns']['Row']> & {
            order_id: string
            customer_id: string
            reason: string
          }
          Update: Partial<Database['public']['Tables']['returns']['Row']>
          Relationships: []
        }
        discounts: {
          Row: {
            id: string
            code: string | null
            type: DiscountType
            value: number
            scope: DiscountScope
            scope_ids: string[]
            min_subtotal_cents: number
            max_uses: number | null
            max_uses_per_customer: number | null
            times_used: number
            starts_at: string | null
            ends_at: string | null
            is_active: boolean
            kind: DiscountKind
            title: string
            excluded_collection_ids: string[]
            email_automation_id: string | null
            max_discounted_items: number | null
            /** Caps a percentage discount's total cut (0155). */
            max_discount_cents: number | null
            excludes_free_shipping: boolean
            stacks_with_sale: boolean
            /** Bundle deals only — see 0131_discount_bundle_min_quantity.sql. */
            min_quantity: number | null
            /** Free gift deals only: collections the free item is picked from. */
            gift_collection_ids: string[]
            created_at: string
            updated_at: string
          }
          Insert: Partial<Database['public']['Tables']['discounts']['Row']> & {
            type: DiscountType
            value: number
            title: string
          }
          Update: Partial<Database['public']['Tables']['discounts']['Row']>
          Relationships: []
        }
        email_automations: {
          Row: {
            id: string
            event_type: EmailAutomationEventType
            name: string
            is_active: boolean
            subject: string
            blocks: EmailBlock[]
            discount_id: string | null
            delay_hours: number
            created_at: string
            updated_at: string
          }
          Insert: Partial<
            Database['public']['Tables']['email_automations']['Row']
          > & {
            event_type: EmailAutomationEventType
            name: string
          }
          Update: Partial<
            Database['public']['Tables']['email_automations']['Row']
          >
          Relationships: []
        }
        email_sends: {
          Row: {
            id: string
            email_automation_id: string
            recipient_email: string
            discount_id: string | null
            sent_at: string
          }
          Insert: Partial<
            Database['public']['Tables']['email_sends']['Row']
          > & {
            email_automation_id: string
            recipient_email: string
          }
          Update: Partial<Database['public']['Tables']['email_sends']['Row']>
          Relationships: []
        }
        exchange_rates: {
          Row: {
            currency: string
            rate_to_php: number
            updated_at: string
          }
          Insert: Partial<
            Database['public']['Tables']['exchange_rates']['Row']
          > & {
            currency: string
            rate_to_php: number
          }
          Update: Partial<Database['public']['Tables']['exchange_rates']['Row']>
          Relationships: []
        }
        cod_restrictions: {
          Row: {
            id: string
            title: string
            scope: CodRestrictionScope
            scope_ids: string[]
            is_active: boolean
            created_at: string
            updated_at: string
          }
          Insert: Partial<
            Database['public']['Tables']['cod_restrictions']['Row']
          > & {
            title: string
            scope: CodRestrictionScope
          }
          Update: Partial<
            Database['public']['Tables']['cod_restrictions']['Row']
          >
          Relationships: []
        }
        cod_restricted_cities: {
          Row: {
            id: string
            region: string
            province: string
            city: string
            reason: string | null
            is_active: boolean
            created_at: string
            updated_at: string
          }
          Insert: Partial<
            Database['public']['Tables']['cod_restricted_cities']['Row']
          > & {
            region: string
            province: string
            city: string
          }
          Update: Partial<
            Database['public']['Tables']['cod_restricted_cities']['Row']
          >
          Relationships: []
        }
        restock_decision_sightings: {
          Row: {
            product_id: string
            first_flagged_at: string
          }
          Insert: Partial<
            Database['public']['Tables']['restock_decision_sightings']['Row']
          > & {
            product_id: string
          }
          Update: Partial<
            Database['public']['Tables']['restock_decision_sightings']['Row']
          >
          Relationships: []
        }
        restock_decision_view_state: {
          Row: {
            id: boolean
            last_viewed_at: string
          }
          Insert: Partial<
            Database['public']['Tables']['restock_decision_view_state']['Row']
          >
          Update: Partial<
            Database['public']['Tables']['restock_decision_view_state']['Row']
          >
          Relationships: []
        }
        markets: {
          Row: {
            id: string
            markup_percent: number
            is_active: boolean
            shipping_name: string | null
            shipping_price_cents: number | null
            shipping_currency: string
            free_shipping_min_subtotal_cents: number | null
            free_shipping_min_items: number | null
            cod_enabled: boolean
            created_at: string
            updated_at: string
          }
          Insert: Partial<Database['public']['Tables']['markets']['Row']> & {
            markup_percent: number
          }
          Update: Partial<Database['public']['Tables']['markets']['Row']>
          Relationships: []
        }
        market_countries: {
          Row: {
            market_id: string
            country_code: string
          }
          Insert: Database['public']['Tables']['market_countries']['Row']
          Update: Partial<
            Database['public']['Tables']['market_countries']['Row']
          >
          Relationships: [
            {
              foreignKeyName: 'market_countries_market_id_fkey'
              columns: ['market_id']
              isOneToOne: false
              referencedRelation: 'markets'
              referencedColumns: ['id']
            },
          ]
        }
        reviews: {
          Row: {
            id: string
            product_id: string
            order_id: string | null
            customer_email: string
            customer_name: string | null
            rating: number
            review_text: string | null
            photo_urls: string[]
            status: ReviewStatus
            imported_source: string | null
            imported_review_id: string | null
            created_at: string
            updated_at: string
          }
          Insert: Partial<Database['public']['Tables']['reviews']['Row']> & {
            product_id: string
            customer_email: string
            rating: number
          }
          Update: Partial<Database['public']['Tables']['reviews']['Row']>
          Relationships: [
            {
              foreignKeyName: 'reviews_product_id_fkey'
              columns: ['product_id']
              isOneToOne: false
              referencedRelation: 'products'
              referencedColumns: ['id']
            },
            {
              foreignKeyName: 'reviews_order_id_fkey'
              columns: ['order_id']
              isOneToOne: false
              referencedRelation: 'orders'
              referencedColumns: ['id']
            },
          ]
        }
        staff_users: {
          Row: {
            id: string
            auth_user_id: string
            full_name: string
            role: StaffRole
            is_active: boolean
            can_manage_payroll: boolean
            can_view_live_payroll: boolean
            created_at: string
            updated_at: string
          }
          Insert: Partial<
            Database['public']['Tables']['staff_users']['Row']
          > & {
            auth_user_id: string
            full_name: string
          }
          Update: Partial<Database['public']['Tables']['staff_users']['Row']>
          Relationships: []
        }
        order_email_messages: {
          Row: {
            id: string
            order_id: string
            direction: 'outbound' | 'inbound'
            subject: string
            body_html: string | null
            body_text: string | null
            from_address: string
            to_address: string
            resend_email_id: string | null
            staff_user_id: string | null
            read_at: string | null
            created_at: string
            attachments: Array<{
              filename: string
              contentType: string
              size: number
              url: string
            }> | null
          }
          Insert: Partial<
            Database['public']['Tables']['order_email_messages']['Row']
          > & {
            order_id: string
            direction: 'outbound' | 'inbound'
            subject: string
            from_address: string
            to_address: string
          }
          Update: Partial<
            Database['public']['Tables']['order_email_messages']['Row']
          >
          Relationships: [
            {
              foreignKeyName: 'order_email_messages_order_id_fkey'
              columns: ['order_id']
              isOneToOne: false
              referencedRelation: 'orders'
              referencedColumns: ['id']
            },
            {
              foreignKeyName: 'order_email_messages_staff_user_id_fkey'
              columns: ['staff_user_id']
              isOneToOne: false
              referencedRelation: 'staff_users'
              referencedColumns: ['id']
            },
          ]
        }
        activity_logs: {
          Row: {
            id: string
            actor_type: ActivityActorType
            staff_user_id: string | null
            customer_id: string | null
            action: string
            entity_type: string | null
            entity_id: string | null
            metadata: Record<string, unknown>
            ip_address: string | null
            created_at: string
          }
          Insert: Partial<
            Database['public']['Tables']['activity_logs']['Row']
          > & {
            actor_type: ActivityActorType
            action: string
          }
          Update: Partial<Database['public']['Tables']['activity_logs']['Row']>
          Relationships: []
        }
        manual_expenses: {
          Row: {
            id: string
            expense_date: string
            category: string
            description: string | null
            amount_cents: number
            created_by: string | null
            created_at: string
          }
          Insert: Partial<
            Database['public']['Tables']['manual_expenses']['Row']
          > & {
            expense_date: string
            category: string
            amount_cents: number
          }
          Update: Partial<
            Database['public']['Tables']['manual_expenses']['Row']
          >
          Relationships: []
        }
        meta_campaign_product_mappings: {
          Row: {
            id: string
            campaign_name: string
            product_id: string
            created_at: string
            updated_at: string
          }
          Insert: Partial<
            Database['public']['Tables']['meta_campaign_product_mappings']['Row']
          > & {
            campaign_name: string
            product_id: string
          }
          Update: Partial<
            Database['public']['Tables']['meta_campaign_product_mappings']['Row']
          >
          Relationships: [
            {
              foreignKeyName: 'meta_campaign_product_mappings_product_id_fkey'
              columns: ['product_id']
              isOneToOne: false
              referencedRelation: 'products'
              referencedColumns: ['id']
            },
          ]
        }
        marketplace_connections: {
          Row: {
            id: string
            marketplace: MarketplaceName
            shop_name: string | null
            external_shop_id: string | null
            shop_cipher: string | null
            access_token_encrypted: string | null
            refresh_token_encrypted: string | null
            token_expires_at: string | null
            status: MarketplaceConnectionStatus
            inventory_sync_enabled: boolean
            price_sync_enabled: boolean
            price_markup_percent: number
            connected_by: string | null
            created_at: string
            updated_at: string
          }
          Insert: Partial<
            Database['public']['Tables']['marketplace_connections']['Row']
          > & {
            marketplace: MarketplaceName
          }
          Update: Partial<
            Database['public']['Tables']['marketplace_connections']['Row']
          >
          Relationships: []
        }
        marketplace_product_mappings: {
          Row: {
            id: string
            marketplace_connection_id: string
            variant_id: string
            external_product_id: string | null
            external_sku: string | null
            external_variant_id: string
            sync_status: MarketplaceSyncStatus
            last_synced_at: string | null
            last_pushed_quantity: number | null
            created_at: string
            updated_at: string
          }
          Insert: Partial<
            Database['public']['Tables']['marketplace_product_mappings']['Row']
          > & {
            marketplace_connection_id: string
            variant_id: string
            external_variant_id: string
          }
          Update: Partial<
            Database['public']['Tables']['marketplace_product_mappings']['Row']
          >
          Relationships: []
        }
        marketplace_category_defaults: {
          Row: {
            id: string
            marketplace: string
            product_type: ProductType
            category_id: string
            category_name: string
            attribute_defaults: unknown
            created_at: string
            updated_at: string
          }
          Insert: Partial<
            Database['public']['Tables']['marketplace_category_defaults']['Row']
          > & {
            marketplace: string
            product_type: ProductType
            category_id: string
            category_name: string
          }
          Update: Partial<
            Database['public']['Tables']['marketplace_category_defaults']['Row']
          >
          Relationships: []
        }
        webhook_events: {
          Row: {
            id: string
            source: WebhookSource
            event_type: string
            external_event_id: string
            payload: Record<string, unknown>
            status: WebhookStatus
            received_at: string
            processed_at: string | null
            error_message: string | null
          }
          Insert: Partial<
            Database['public']['Tables']['webhook_events']['Row']
          > & {
            source: WebhookSource
            event_type: string
            external_event_id: string
            payload: Record<string, unknown>
          }
          Update: Partial<Database['public']['Tables']['webhook_events']['Row']>
          Relationships: []
        }
        storefront_presence: {
          Row: {
            visitor_id: string
            brand: string
            path: string | null
            last_seen_at: string
          }
          Insert: Partial<
            Database['public']['Tables']['storefront_presence']['Row']
          > & {
            visitor_id: string
          }
          Update: Partial<
            Database['public']['Tables']['storefront_presence']['Row']
          >
          Relationships: []
        }
        storefront_visits: {
          Row: {
            id: string
            visitor_id: string
            path: string
            event_type: string
            product_id: string | null
            metadata: Record<string, unknown>
            brand: string
            country: string | null
            city: string | null
            ab_card_sizes: 'A' | 'B' | null
            created_at: string
          }
          Insert: Partial<
            Database['public']['Tables']['storefront_visits']['Row']
          > & {
            visitor_id: string
            path: string
          }
          Update: Partial<
            Database['public']['Tables']['storefront_visits']['Row']
          >
          Relationships: []
        }
        store_feedback: {
          Row: {
            id: string
            name: string | null
            email: string
            phone: string | null
            comment: string | null
            created_at: string
          }
          Insert: Partial<
            Database['public']['Tables']['store_feedback']['Row']
          > & {
            email: string
          }
          Update: Partial<Database['public']['Tables']['store_feedback']['Row']>
          Relationships: []
        }
        sync_logs: {
          Row: {
            id: string
            marketplace: MarketplaceName
            operation: string
            status: SyncLogStatus
            detail: Record<string, unknown>
            error_message: string | null
            created_at: string
          }
          Insert: Partial<Database['public']['Tables']['sync_logs']['Row']> & {
            marketplace: MarketplaceName
            operation: string
            status: SyncLogStatus
          }
          Update: Partial<Database['public']['Tables']['sync_logs']['Row']>
          Relationships: []
        }
      }
    Views: {
      /** 0145 — approved-review stats per product. */
      product_review_stats: {
        Row: {
          product_id: string
          brand: string
          review_count: number
          avg_rating: number
          rating_5: number
          rating_4: number
          rating_3: number
          rating_2: number
          rating_1: number
          photo_count: number
        }
        Relationships: []
      }
      order_financial_refunds: {
        Row: {
          order_id: string
          refund_amount_cents: number | null
          status: string
        }
        Relationships: []
      }

      storefront_product_listing: {
        Row: {
          id: string
          slug: string
          name: string
          name_search: string
          description: string | null
          product_type: ProductType
          images: string[]
          tags: string[]
          created_at: string
          updated_at: string
          min_price_cents: number
          total_stock: number
          brand: ProductBrand
          has_pre_order_stock: boolean
          /** See migration 0151 / lib/storefront/card-sizes.ts ListingSize. */
          sizes: {
            size: string
            available: boolean
            low: boolean
            left: number | null
            preorder: boolean
          }[]
        }
        Relationships: []
      }
      discounts_with_status: {
        Row: {
          id: string
          code: string | null
          type: DiscountType
          value: number
          scope: DiscountScope
          scope_ids: string[]
          min_subtotal_cents: number
          max_uses: number | null
          max_uses_per_customer: number | null
          times_used: number
          starts_at: string | null
          ends_at: string | null
          is_active: boolean
          kind: DiscountKind
          title: string
          excluded_collection_ids: string[]
          email_automation_id: string | null
          max_discounted_items: number | null
          max_discount_cents: number | null
          excludes_free_shipping: boolean
          stacks_with_sale: boolean
          /** Bundle deals only — see 0131_discount_bundle_min_quantity.sql. */
          min_quantity: number | null
          /** Free gift deals only: collections the free item is picked from. */
          gift_collection_ids: string[]
          created_at: string
          updated_at: string
          status: string
        }
        Relationships: []
      }
      admin_product_listing: {
        Row: {
          id: string
          slug: string
          name: string
          name_search: string
          description: string | null
          description_ja: string | null
          description_ko: string | null
          description_zh: string | null
          product_type: ProductType
          status: ProductStatus
          brand: ProductBrand
          images: string[]
          tags: string[]
          seo_title: string | null
          seo_description: string | null
          created_at: string
          updated_at: string
          total_stock: number
        }
        Relationships: []
      }
      checkout_funnel_daily: {
        Row: {
          day: string
          checkout_start: number
          checkout_view: number
          email_entered: number
          address_entered: number
          shipping_shown: number
          payment_selected: number
          place_order_clicked: number
          order_success: number
          cod_selected: number
          online_selected: number
          start_to_view_pct: number | null
          view_to_email_pct: number | null
          email_to_address_pct: number | null
          address_to_shipping_pct: number | null
          shipping_to_payment_pct: number | null
          payment_to_place_order_pct: number | null
          place_order_to_success_pct: number | null
          overall_start_to_success_pct: number | null
        }
        Relationships: []
      }
      checkout_shipping_dropoff_by_region: {
        Row: {
          region: string | null
          free_shipping: boolean | null
          shipping_shown_carts: number
          place_order_clicked_carts: number
          conversion_pct: number | null
        }
        Relationships: []
      }
    }
    Functions: {
      ab_card_sizes_report: {
        Args: { p_start: string; p_end: string }
        Returns: {
          variant: 'A' | 'B'
          visitors: number
          product_views: number
          add_to_cart_visitors: number
          checkout_visitors: number
          orders: number
          revenue_cents: number
          size_filter_visitors: number
          size_chip_clicks: number
        }[]
      }
      tiktok_live_order_totals: {
        Args: { p_start: string; p_end: string }
        Returns: {
          live_id: string
          orders: number
          sales_cents: number
          cancelled_orders: number
          cancelled_cents: number
        }[]
      }
      record_gateway_refund: {
        Args: {
          p_gateway: string
          p_reference: string
          p_refund_id: string
          p_currency: string
          p_minor_amount: number
        }
        Returns: string
      }

      mint_checkout_order: {
        Args: { p_reservation_id: string; p_payment: Record<string, unknown> }
        Returns: { id: string; orderNumber: string; created: boolean }
      }

      hold_gift_card: {
        Args: {
          p_code: string
          p_amount_cents: number
          p_forfeit_leftover: boolean
        }
        Returns: {
          redemptionId: string
          giftCardId: string
          amountCents: number
          debitedCents: number
        }
      }
      mint_gift_card_purchase: {
        Args: {
          p_purchase_id: string
          p_code: string
          p_provider: PaymentProvider
          p_reference: string
        }
        Returns: { giftCardId: string; code: string; created: boolean }
      }
      release_gift_card_redemption: {
        Args: { p_redemption_id: string }
        Returns: boolean
      }
      release_gift_card_for_reservation: {
        Args: { p_reservation_id: string }
        Returns: number
      }
      release_stale_gift_card_holds: {
        Args: Record<string, never>
        Returns: number
      }
      capture_gift_card_redemption: {
        Args: { p_redemption_id: string; p_order_id: string }
        Returns: { amountCents: number; shortfallCents: number }
      }

      reserve_event_slot: {
        Args: {
          p_event_id: string
          p_full_name: string
          p_age: number
          p_email: string | null
          p_phone: string | null
        }
        Returns: EventRegistrationRow
      }
      draw_giveaway_winner: {
        Args: { p_event_id: string }
        Returns: EventRegistrationRow
      }
      mint_event_registration: {
        Args: { p_registration_id: string }
        Returns: EventRegistrationRow
      }
      release_event_slot: {
        Args: { p_registration_id: string }
        Returns: undefined
      }
      remove_event_registration: {
        Args: { p_registration_id: string }
        Returns: EventRegistrationRow
      }

      creator_admin_command: {
        Args: {
          p_staff_id: string
          p_action: string
          p_data: Record<string, unknown>
        }
        Returns: string
      }
      creator_performance: {
        Args: { p_start: string | null; p_end: string | null }
        Returns: Record<string, unknown>[]
      }
      creator_detail: {
        Args: {
          p_creator_id: string
          p_start: string | null
          p_end: string | null
          p_tz?: string
        }
        Returns: Record<string, unknown>
      }
      backfill_creator_code_orders: {
        Args: { p_creator_id: string }
        Returns: number
      }
      reconcile_creator_order: {
        Args: { p_order_id: string }
        Returns: undefined
      }

      get_eligible_abandoned_carts: {
        Args: {
          p_automation_id: string
          p_cutoff: string
          p_limit: number
          p_max_age_days?: number
        }
        Returns: {
          id: string
          session_token: string
          email: string
          currency: string
          updated_at: string
          recovery_token: string | null
          unsubscribe_token: string | null
          abandoned_cart_discount_id: string | null
        }[]
      }
      reserve_variant_stock: {
        Args: {
          p_variant_id: string
          p_quantity: number
          p_location_code?: string
          p_reference_type?: string | null
          p_reference_id?: string | null
        }
        Returns: boolean
      }
      release_variant_stock: {
        Args: {
          p_variant_id: string
          p_quantity: number
          p_location_code?: string
          p_reference_type?: string | null
          p_reference_id?: string | null
        }
        Returns: undefined
      }
      commit_variant_stock: {
        Args: {
          p_variant_id: string
          p_quantity: number
          p_location_code?: string
          p_reference_type?: string | null
          p_reference_id?: string | null
        }
        Returns: undefined
      }
      set_returned_item_check: {
        Args: {
          p_order_id: string
          p_kind: string
          p_order_item_id: string
          p_outcome: string | null
          p_quantity_received: number
          p_note: string | null
          p_staff_id: string
        }
        Returns: number
      }
      restock_variant_stock: {
        Args: {
          p_variant_id: string
          p_quantity: number
          p_location_code?: string
          p_reference_type?: string | null
          p_reference_id?: string | null
        }
        Returns: undefined
      }
      reserve_pre_order_stock: {
        Args: {
          p_variant_id: string
          p_quantity: number
        }
        Returns: boolean
      }
      release_pre_order_stock: {
        Args: {
          p_variant_id: string
          p_quantity: number
        }
        Returns: undefined
      }
      get_visitor_totals: {
        Args: {
          p_from: string
          p_to: string
          p_brand?: string | null
        }
        Returns: { unique_visitors: number; page_views: number }[]
      }
      get_visitor_countries: {
        Args: {
          p_from: string
          p_to: string
          p_brand?: string | null
        }
        Returns: {
          country: string | null
          unique_visitors: number
          page_views: number
        }[]
      }
      get_visitor_cities: {
        Args: {
          p_from: string
          p_to: string
          p_brand?: string | null
        }
        Returns: {
          city: string
          country: string | null
          unique_visitors: number
          page_views: number
        }[]
      }
      get_visitor_bucket_counts: {
        Args: {
          p_from: string
          p_to: string
          p_hourly: boolean
          p_brand?: string | null
        }
        Returns: { bucket_key: string; unique_visitors: number }[]
      }
      get_product_view_counts: {
        Args: {
          p_from: string
          p_to: string
          p_brand?: string | null
        }
        Returns: { product_id: string; view_count: number }[]
      }
      get_product_last_activity: {
        Args: { product_ids: string[] }
        Returns: {
          product_id: string
          updated_at: string
          staff_name: string | null
          total_stock_delta: number | null
        }[]
      }
      get_variant_last_activity: {
        Args: { variant_ids: string[] }
        Returns: {
          variant_id: string
          updated_at: string
          staff_name: string | null
          metadata: Record<string, unknown>
        }[]
      }
    }
    Enums: Record<string, never>
    CompositeTypes: Record<string, never>
  }
}
