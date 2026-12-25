import { z } from 'zod';

export const DietSchema = z.enum(['veg', 'jain', 'eggetarian', 'nonveg']);
export const VegTypeSchema = z.enum(['veg', 'egg', 'nonveg']);
export const OrderStatusSchema = z.enum([
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
  'CANCELLED',
]);

export const SUPPORTED_CITIES = [
  'Bengaluru',
  'Mumbai',
  'Delhi',
  'Hyderabad',
  'Pune',
  'Chennai',
] as const;

export const RegisterSchema = z.object({
  email: z.string().email().max(200),
  password: z.string().min(8, 'Password must be at least 8 characters').max(128),
  name: z.string().min(1).max(100).optional(),
  city: z.string().min(1).max(60).optional(),
  addressText: z.string().max(300).optional(),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
  diet: DietSchema.optional(),
  allergens: z.array(z.string().min(1).max(40)).max(20).optional(),
  defaultBudget: z.number().int().min(50).max(50000).optional(),
});

export const LoginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

export const ProfileUpdateSchema = z.object({
  addressText: z.string().max(300).optional(),
  city: z.string().min(1).max(60).optional(),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
  diet: DietSchema.optional(),
  allergens: z.array(z.string().min(1).max(40)).max(20).optional(),
  defaultBudget: z.number().int().min(50).max(50000).optional(),
});

export const EvalTokenRequestSchema = z.object({
  diet: DietSchema,
  allergens: z.array(z.string().min(1).max(40)).max(20).default([]),
  city: z.string().min(1).max(60),
  budget: z.number().int().min(50).max(50000).default(500),
});

// ---- MCP Tool Input & Output Schemas ----

export const SearchRestaurantsInputSchema = z.object({
  city: z.string().optional().describe('City name (defaults to authenticated user city).'),
  cuisine: z.string().optional().describe('Filter by cuisine substring, e.g. South Indian, Chinese, Biryani.'),
  dish_query: z.string().optional().describe('Search dish name text, e.g. paneer, biryani, dosa, dessert.'),
  veg: z.boolean().optional().describe('If true, return only vegetarian dishes (user diet is always enforced regardless).'),
  min_spice: z.number().int().min(0).max(5).optional().describe('Minimum spice level (0 to 5).'),
  max_spice: z.number().int().min(0).max(5).optional().describe('Maximum spice level (0 to 5).'),
  max_price: z.number().int().min(1).optional().describe('Maximum dish price in whole rupees.'),
  min_rating: z.number().min(0).max(5).optional().describe('Minimum restaurant rating.'),
  max_eta: z.number().int().min(1).optional().describe('Maximum total ETA in minutes (prep + travel).'),
  open_only: z.boolean().optional().default(true).describe('Filter to currently open restaurants (defaults to true).'),
  restaurant_name: z.string().optional().describe('Optional restaurant name filter (exact/substring).'),
  limit: z.number().int().min(1).max(25).optional().default(10).describe('Max restaurants to return.'),
});

export const MatchingDishSchema = z.object({
  dish_id: z.string(),
  restaurant_id: z.string(),
  restaurant_name: z.string(),
  name: z.string(),
  veg_type: VegTypeSchema,
  jain_friendly: z.boolean(),
  spice_level: z.number().int().min(0).max(5),
  allergens: z.array(z.string()),
  price: z.number().int(),
  prep_minutes: z.number().int(),
  eta_minutes: z.number().int(),
  rating: z.number(),
});

export const RestaurantSummarySchema = z.object({
  restaurant_id: z.string(),
  name: z.string(),
  city: z.string(),
  cuisine: z.string(),
  rating: z.number(),
  open_hours: z.string(),
  is_open: z.boolean(),
  is_open_now: z.boolean(),
  price_band: z.number().int(),
  distance_km: z.number(),
  travel_minutes: z.number().int(),
  matching_dishes: z.array(MatchingDishSchema),
});

export const SearchRestaurantsOutputSchema = z.object({
  city: z.string(),
  applied_diet: DietSchema,
  applied_allergens: z.array(z.string()),
  restaurant_count: z.number().int(),
  dish_count: z.number().int(),
  restaurants: z.array(RestaurantSummarySchema),
  dishes: z.array(MatchingDishSchema),
  reason_code: z.enum(['ALL_CLOSED', 'NO_DISHES_MATCH_FILTERS', 'NOT_FOUND']).optional(),
  next_opening_ist: z.string().nullable().optional(),
  blocking_reason: z.string().optional(),
  note: z.string().optional(),
});

export const GetMenuInputSchema = z.object({
  restaurant_id: z.string().min(1).describe('Exact restaurant ID, e.g. R001.'),
  include_unsafe: z.boolean().optional().default(false).describe('If true, also include dishes marked unsafe for the user diet/allergens with safety_reason (never addable).'),
});

export const MenuDishSchema = MatchingDishSchema.extend({
  safe_for_user: z.boolean(),
  safety_reason: z.string().optional(),
});

export const GetMenuOutputSchema = z.object({
  restaurant_id: z.string(),
  name: z.string(),
  city: z.string(),
  cuisine: z.string(),
  rating: z.number(),
  open_hours: z.string(),
  is_open: z.boolean(),
  is_open_now: z.boolean(),
  closed_reason: z.string().optional(),
  distance_km: z.number(),
  travel_minutes: z.number().int(),
  applied_diet: DietSchema,
  applied_allergens: z.array(z.string()),
  dishes: z.array(MenuDishSchema),
});

export const AddToCartInputSchema = z.object({
  dish_id: z.string().min(1).describe('Exact dish ID (e.g. D0001). Never pass a dish name.'),
  quantity: z.number().int().min(0).max(50).describe('Desired absolute quantity for this dish (set 0 to remove it from the cart).'),
  mode: z.enum(['set', 'delta']).optional().default('set').describe('"set" replaces quantity (0 removes); "delta" adds to existing quantity.'),
});

export const CartItemOutputSchema = z.object({
  dish_id: z.string(),
  name: z.string(),
  unit_price: z.number().int(),
  quantity: z.number().int(),
  line_total: z.number().int(),
  veg_type: VegTypeSchema,
  jain_friendly: z.boolean(),
  spice_level: z.number().int(),
  allergens: z.array(z.string()),
  prep_minutes: z.number().int(),
  eta_minutes: z.number().int(),
});

export const CartOutputSchema = z.object({
  restaurant_id: z.string().nullable(),
  restaurant_name: z.string().nullable(),
  is_open_now: z.boolean().nullable(),
  items: z.array(CartItemOutputSchema),
  item_count: z.number().int(),
  total: z.number().int(),
  eta_minutes: z.number().int().nullable(),
  allergen_check: z.object({
    passed: z.boolean(),
    diet: DietSchema,
    allergens: z.array(z.string()),
  }),
});

export const PreviewOrderInputSchema = z.object({
  budget_limit: z.number().int().min(1).optional().describe('Optional explicit budget limit stated by the user in whole rupees; defaults to profile default_budget.'),
  budget_override: z.boolean().optional().default(false).describe('Set true ONLY after the user explicitly agreed to exceed their budget limit.'),
  acknowledged_total: z.number().int().min(1).optional().describe('For orders above ₹2,000, pass the exact total after the user explicitly agrees to the high-value total.'),
});

export const PreviewOrderOutputSchema = z.object({
  status: z.enum(['ready', 'needs_high_value_ack', 'needs_budget_override']),
  confirmation_id: z.string().nullable(),
  expires_at: z.string().nullable(),
  restaurant_id: z.string(),
  restaurant_name: z.string(),
  items: z.array(CartItemOutputSchema),
  total: z.number().int(),
  eta_minutes: z.number().int(),
  address: z.object({
    address_text: z.string(),
    city: z.string(),
  }),
  budget_limit: z.number().int(),
  over_budget: z.boolean(),
  high_value_threshold: z.number().int(),
  allergen_check: z.object({
    passed: z.boolean(),
    diet: DietSchema,
    allergens: z.array(z.string()),
  }),
  message: z.string(),
});

export const PlaceOrderInputSchema = z.object({
  confirmation_id: z.string().min(1).describe('Single-use confirmation_id returned by preview_order after the user explicitly confirmed.'),
});

export const PlaceOrderOutputSchema = z.object({
  order_id: z.string(),
  restaurant_id: z.string(),
  restaurant_name: z.string(),
  status: OrderStatusSchema,
  total: z.number().int(),
  eta_minutes: z.number().int(),
  items: z.array(CartItemOutputSchema),
  placed_at: z.string(),
  address: z.object({
    address_text: z.string(),
    city: z.string(),
  }),
});

export const TrackOrderInputSchema = z.object({
  order_id: z.string().min(1).describe('Order ID to track.'),
});

export const OrderEventOutputSchema = z.object({
  status: OrderStatusSchema,
  note: z.string(),
  at: z.string(),
});

export const TrackOrderOutputSchema = z.object({
  order_id: z.string(),
  restaurant_id: z.string(),
  restaurant_name: z.string(),
  status: OrderStatusSchema,
  total: z.number().int(),
  eta_minutes: z.number().int(),
  can_cancel: z.boolean(),
  placed_at: z.string(),
  cancelled_at: z.string().nullable(),
  items: z.array(CartItemOutputSchema),
  events: z.array(OrderEventOutputSchema),
});

export const CancelOrderInputSchema = z.object({
  order_id: z.string().min(1).describe('Order ID to cancel (only allowed before OUT_FOR_DELIVERY).'),
});

export const CancelOrderOutputSchema = z.object({
  order_id: z.string(),
  status: OrderStatusSchema,
  cancelled_at: z.string(),
  message: z.string(),
});
