import {
  pgTable,
  text,
  integer,
  doublePrecision,
  boolean,
  timestamp,
  jsonb,
  primaryKey,
  index,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: text('id').primaryKey(),
  email: text('email').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  name: text('name').notNull().default(''),
  isEval: boolean('is_eval').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export type DietType = 'veg' | 'jain' | 'eggetarian' | 'nonveg';

export const profiles = pgTable('profiles', {
  userId: text('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  addressText: text('address_text').notNull().default(''),
  city: text('city').notNull(),
  lat: doublePrecision('lat').notNull(),
  lng: doublePrecision('lng').notNull(),
  diet: text('diet').$type<DietType>().notNull().default('veg'),
  allergens: jsonb('allergens').$type<string[]>().notNull().default([]),
  defaultBudget: integer('default_budget').notNull().default(500),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const apiTokens = pgTable(
  'api_tokens',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    label: text('label').notNull().default('default'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (t) => [index('api_tokens_user_idx').on(t.userId)]
);

export const restaurants = pgTable(
  'restaurants',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    city: text('city').notNull(),
    cuisine: text('cuisine').notNull(),
    // Stored for audit/testing only; NEVER returned by MCP tools or agent prompts.
    description: text('description').notNull().default(''),
    lat: doublePrecision('lat').notNull(),
    lng: doublePrecision('lng').notNull(),
    rating: doublePrecision('rating').notNull(),
    openHours: text('open_hours').notNull(),
    isOpen: boolean('is_open').notNull().default(true),
    priceBand: integer('price_band').notNull().default(2),
  },
  (t) => [index('restaurants_city_idx').on(t.city)]
);

export type VegType = 'veg' | 'egg' | 'nonveg';

export const dishes = pgTable(
  'dishes',
  {
    id: text('id').primaryKey(),
    restaurantId: text('restaurant_id')
      .notNull()
      .references(() => restaurants.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    vegType: text('veg_type').$type<VegType>().notNull(),
    jainFriendly: boolean('jain_friendly').notNull().default(false),
    spiceLevel: integer('spice_level').notNull().default(0), // 0..5 in dataset
    allergens: jsonb('allergens').$type<string[]>().notNull().default([]),
    price: integer('price').notNull(), // whole rupees
    prepMinutes: integer('prep_minutes').notNull(),
    rating: doublePrecision('rating').notNull(),
  },
  (t) => [
    index('dishes_restaurant_idx').on(t.restaurantId),
    index('dishes_veg_idx').on(t.vegType),
  ]
);

export const carts = pgTable(
  'carts',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .unique()
      .references(() => users.id, { onDelete: 'cascade' }),
    restaurantId: text('restaurant_id').references(() => restaurants.id, {
      onDelete: 'set null',
    }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  }
);

export const cartItems = pgTable(
  'cart_items',
  {
    cartId: text('cart_id')
      .notNull()
      .references(() => carts.id, { onDelete: 'cascade' }),
    dishId: text('dish_id')
      .notNull()
      .references(() => dishes.id, { onDelete: 'cascade' }),
    quantity: integer('quantity').notNull(),
    addedAt: timestamp('added_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.cartId, t.dishId] })]
);

export interface OrderItemSnapshot {
  dish_id: string;
  name: string;
  unit_price: number;
  quantity: number;
  line_total: number;
  prep_minutes: number;
  veg_type: VegType;
  jain_friendly: boolean;
  allergens: string[];
  spice_level: number;
}

export const orderPreviews = pgTable(
  'order_previews',
  {
    id: text('id').primaryKey(), // confirmation_id
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    restaurantId: text('restaurant_id')
      .notNull()
      .references(() => restaurants.id),
    cartHash: text('cart_hash').notNull(),
    itemsSnapshot: jsonb('items_snapshot').$type<OrderItemSnapshot[]>().notNull(),
    total: integer('total').notNull(),
    etaMinutes: integer('eta_minutes').notNull(),
    addressSnapshot: jsonb('address_snapshot')
      .$type<{ addressText: string; city: string; lat: number; lng: number }>()
      .notNull(),
    budgetLimit: integer('budget_limit').notNull(),
    budgetOverride: boolean('budget_override').notNull().default(false),
    highValueAck: boolean('high_value_ack').notNull().default(false),
    threadId: text('thread_id'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('order_previews_user_idx').on(t.userId)]
);

export const highValueAcks = pgTable(
  'high_value_acks',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    cartHash: text('cart_hash').notNull(),
    total: integer('total').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
  },
  (t) => [index('high_value_acks_user_idx').on(t.userId)]
);

export type OrderStatus =
  | 'PLACED'
  | 'ACCEPTED'
  | 'PREPARING'
  | 'OUT_FOR_DELIVERY'
  | 'DELIVERED'
  | 'CANCELLED';

export const orders = pgTable(
  'orders',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    restaurantId: text('restaurant_id')
      .notNull()
      .references(() => restaurants.id),
    previewId: text('preview_id')
      .notNull()
      .unique()
      .references(() => orderPreviews.id),
    status: text('status').$type<OrderStatus>().notNull().default('PLACED'),
    total: integer('total').notNull(),
    etaMinutes: integer('eta_minutes').notNull(),
    itemsSnapshot: jsonb('items_snapshot').$type<OrderItemSnapshot[]>().notNull(),
    addressSnapshot: jsonb('address_snapshot')
      .$type<{ addressText: string; city: string; lat: number; lng: number }>()
      .notNull(),
    lifecycleSpeed: doublePrecision('lifecycle_speed').notNull().default(1),
    placedAt: timestamp('placed_at', { withTimezone: true }).notNull().defaultNow(),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('orders_user_idx').on(t.userId)]
);

export const orderEvents = pgTable(
  'order_events',
  {
    id: text('id').primaryKey(),
    orderId: text('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    status: text('status').$type<OrderStatus>().notNull(),
    note: text('note').notNull().default(''),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('order_events_order_idx').on(t.orderId),
    uniqueIndex('order_events_order_status_uidx').on(t.orderId, t.status),
  ]
);

export interface ThreadConstraints {
  diet?: DietType;
  allergens?: string[];
  budget?: number | null;
  previewShown?: {
    confirmationId: string;
    total: number;
    cartHash: string;
    shownAtMessageIndex: number;
    shownAt: string;
  } | null;
  pendingAck?: {
    type: 'needs_high_value_ack' | 'needs_budget_override';
    total: number;
    budgetLimit: number;
    shownAt: string;
  } | null;
  lastActiveOrderId?: string | null;
}

export const chatThreads = pgTable(
  'chat_threads',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    title: text('title').notNull().default('New order chat'),
    constraints: jsonb('constraints').$type<ThreadConstraints>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('chat_threads_user_idx').on(t.userId)]
);

export interface ToolTraceEntry {
  toolCallId?: string;
  toolName: string;
  input: unknown;
  outputSummary: string;
  output?: unknown;
  isError?: boolean;
  durationMs: number;
}

export const chatMessages = pgTable(
  'chat_messages',
  {
    id: text('id').primaryKey(),
    threadId: text('thread_id')
      .notNull()
      .references(() => chatThreads.id, { onDelete: 'cascade' }),
    role: text('role').$type<'user' | 'assistant' | 'system'>().notNull(),
    content: text('content').notNull(),
    toolTraces: jsonb('tool_traces').$type<ToolTraceEntry[]>().notNull().default([]),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('chat_messages_thread_idx').on(t.threadId)]
);

// Bonus: Shared group orders (each guest's allergens & diet enforced for their items; only host can place)
export const groupOrders = pgTable(
  'group_orders',
  {
    id: text('id').primaryKey(),
    code: text('code').notNull().unique(),
    hostUserId: text('host_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    restaurantId: text('restaurant_id').references(() => restaurants.id),
    title: text('title').notNull().default('Group order'),
    status: text('status').$type<'OPEN' | 'PLACED' | 'CLOSED'>().notNull().default('OPEN'),
    placedOrderId: text('placed_order_id').references(() => orders.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('group_orders_host_idx').on(t.hostUserId)]
);

export const groupOrderItems = pgTable(
  'group_order_items',
  {
    id: text('id').primaryKey(),
    groupOrderId: text('group_order_id')
      .notNull()
      .references(() => groupOrders.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    memberName: text('member_name').notNull(),
    dishId: text('dish_id')
      .notNull()
      .references(() => dishes.id, { onDelete: 'cascade' }),
    quantity: integer('quantity').notNull(),
    dietSnapshot: text('diet_snapshot').$type<DietType>().notNull(),
    allergensSnapshot: jsonb('allergens_snapshot').$type<string[]>().notNull().default([]),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('group_order_items_group_idx').on(t.groupOrderId)]
);
