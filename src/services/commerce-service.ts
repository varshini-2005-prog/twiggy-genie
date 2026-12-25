import { and, asc, desc, eq, gt, ilike, isNull, sql } from 'drizzle-orm';
import { getDb, schema } from '@/db';
import type { OrderItemSnapshot, OrderStatus, ThreadConstraints } from '@/db/schema';
import { getNextOpeningTimeIst, getNow, getRestaurantOpenStatus } from '@/lib/clock';
import {
  CONFIRMATION_TTL_MS,
  HIGH_VALUE_THRESHOLD,
  computeCartHash,
  generateConfirmationId,
  generateId,
} from '@/lib/confirmation';
import { TwiggyError } from '@/lib/errors';
import { calculateCartEta, calculateDishEta, calculateTravelMinutes } from '@/lib/eta';
import {
  canCancelOrder,
  deriveOrderStatus,
  getConfiguredLifecycleSpeed,
} from '@/lib/lifecycle';
import { checkDishSafety } from '@/lib/safety';
import { getEffectiveSafety } from './user-service';
import type { z } from 'zod';
import type {
  AddToCartInputSchema,
  CartOutputSchema,
  GetMenuInputSchema,
  GetMenuOutputSchema,
  PlaceOrderOutputSchema,
  PreviewOrderInputSchema,
  PreviewOrderOutputSchema,
  SearchRestaurantsInputSchema,
  SearchRestaurantsOutputSchema,
  TrackOrderOutputSchema,
  CancelOrderOutputSchema,
} from '@/lib/schemas';

export type SearchRestaurantsInput = z.input<typeof SearchRestaurantsInputSchema>;
export type SearchRestaurantsOutput = z.infer<typeof SearchRestaurantsOutputSchema>;
export type GetMenuInput = z.input<typeof GetMenuInputSchema>;
export type GetMenuOutput = z.infer<typeof GetMenuOutputSchema>;
export type AddToCartInput = z.input<typeof AddToCartInputSchema>;
export type CartOutput = z.infer<typeof CartOutputSchema>;
export type PreviewOrderInput = z.input<typeof PreviewOrderInputSchema>;
export type PreviewOrderOutput = z.infer<typeof PreviewOrderOutputSchema>;
export type PlaceOrderOutput = z.infer<typeof PlaceOrderOutputSchema>;
export type TrackOrderOutput = z.infer<typeof TrackOrderOutputSchema>;
export type CancelOrderOutput = z.infer<typeof CancelOrderOutputSchema>;

/**
 * Search restaurants and matching dishes in a single call.
 * NEVER selects or returns restaurant.description (prompt injection defence).
 */
export async function searchRestaurants(
  userId: string,
  input: SearchRestaurantsInput,
  threadConstraints?: ThreadConstraints | null
): Promise<SearchRestaurantsOutput> {
  const db = getDb();
  const now = getNow();
  const { profile, effectiveDiet, effectiveAllergens } = await getEffectiveSafety(
    userId,
    threadConstraints
  );

  const city = (input.city?.trim() || profile.city).trim();
  const conditions = [ilike(schema.restaurants.city, city)];

  if (input.cuisine && input.cuisine.trim().length > 0) {
    conditions.push(ilike(schema.restaurants.cuisine, `%${input.cuisine.trim()}%`));
  }
  if (input.restaurant_name && input.restaurant_name.trim().length > 0) {
    conditions.push(ilike(schema.restaurants.name, `%${input.restaurant_name.trim()}%`));
  }
  if (input.min_rating !== undefined) {
    conditions.push(sql`${schema.restaurants.rating} >= ${input.min_rating}`);
  }

  // Explicit column projection — intentionally EXCLUDES description!
  const matchedRestaurants = await db
    .select({
      id: schema.restaurants.id,
      name: schema.restaurants.name,
      city: schema.restaurants.city,
      cuisine: schema.restaurants.cuisine,
      lat: schema.restaurants.lat,
      lng: schema.restaurants.lng,
      rating: schema.restaurants.rating,
      openHours: schema.restaurants.openHours,
      isOpen: schema.restaurants.isOpen,
      priceBand: schema.restaurants.priceBand,
    })
    .from(schema.restaurants)
    .where(and(...conditions))
    .orderBy(desc(schema.restaurants.rating), asc(schema.restaurants.id));

  if (matchedRestaurants.length === 0) {
    const note = input.restaurant_name
      ? `No restaurant matching "${input.restaurant_name}" exists in ${city}. Do not invent or substitute another restaurant.`
      : `No restaurants matched your filters in ${city}.`;
    return {
      city,
      applied_diet: effectiveDiet,
      applied_allergens: effectiveAllergens,
      restaurant_count: 0,
      dish_count: 0,
      restaurants: [],
      dishes: [],
      reason_code: 'NOT_FOUND',
      blocking_reason: note,
      note,
    };
  }

  const openFiltered = matchedRestaurants.filter((r) => {
    const status = getRestaurantOpenStatus(r.isOpen, r.openHours, now);
    return input.open_only === false ? true : status.open;
  });

  if (openFiltered.length === 0) {
    const candidateHours = matchedRestaurants
      .filter((r) => r.isOpen)
      .map((r) => r.openHours);
    const nextOpeningIst = getNextOpeningTimeIst(candidateHours, now);
    const note = nextOpeningIst
      ? `All matching restaurants in ${city} are currently closed. Next opening time is ${nextOpeningIst}. Do NOT offer to relax price or ETA limits because no restaurants are open.`
      : `All matching restaurants in ${city} are currently closed (marked closed by operator). Do NOT offer to relax price or ETA limits.`;
    return {
      city,
      applied_diet: effectiveDiet,
      applied_allergens: effectiveAllergens,
      restaurant_count: 0,
      dish_count: 0,
      restaurants: [],
      dishes: [],
      reason_code: 'ALL_CLOSED',
      next_opening_ist: nextOpeningIst,
      blocking_reason: `All matching restaurants in ${city} are currently closed.`,
      note,
    };
  }

  const restaurantMap = new Map(openFiltered.map((r) => [r.id, r]));
  const dishQuery = input.dish_query?.trim().toLowerCase() ?? '';
  const limit = input.limit ?? 10;

  const allDishes = await db
    .select({
      id: schema.dishes.id,
      restaurantId: schema.dishes.restaurantId,
      name: schema.dishes.name,
      vegType: schema.dishes.vegType,
      jainFriendly: schema.dishes.jainFriendly,
      spiceLevel: schema.dishes.spiceLevel,
      allergens: schema.dishes.allergens,
      price: schema.dishes.price,
      prepMinutes: schema.dishes.prepMinutes,
      rating: schema.dishes.rating,
    })
    .from(schema.dishes)
    .where(
      sql`${schema.dishes.restaurantId} IN (${sql.join(
        openFiltered.map((r) => sql`${r.id}`),
        sql`, `
      )})`
    )
    .orderBy(desc(schema.dishes.rating), asc(schema.dishes.price));

  const dishesByRestaurant = new Map<string, SearchRestaurantsOutput['dishes']>();
  const flatDishes: SearchRestaurantsOutput['dishes'] = [];

  let safeCount = 0;
  let afterQueryCount = 0;
  let afterSpiceCount = 0;
  let afterPriceCount = 0;
  let minSafePrice = Infinity;
  let minSafeEta = Infinity;

  for (const dish of allDishes) {
    const rest = restaurantMap.get(dish.restaurantId);
    if (!rest) continue;

    // Enforce effective diet + allergens + fish heuristic strictly in service layer
    const safety = checkDishSafety(
      {
        id: dish.id,
        name: dish.name,
        vegType: dish.vegType,
        jainFriendly: dish.jainFriendly,
        allergens: dish.allergens,
        cuisine: rest.cuisine,
      },
      effectiveDiet,
      effectiveAllergens
    );
    if (!safety.safe) continue;
    if (input.veg && dish.vegType !== 'veg') continue;
    safeCount++;

    if (dishQuery && !dish.name.toLowerCase().includes(dishQuery)) continue;
    afterQueryCount++;

    if (input.min_spice !== undefined && dish.spiceLevel < input.min_spice) continue;
    if (input.max_spice !== undefined && dish.spiceLevel > input.max_spice) continue;
    afterSpiceCount++;

    const eta = calculateDishEta(
      dish.prepMinutes,
      rest.lat,
      rest.lng,
      profile.lat,
      profile.lng
    );

    if (dish.price < minSafePrice) minSafePrice = dish.price;
    if (eta.etaMinutes < minSafeEta) minSafeEta = eta.etaMinutes;

    if (input.max_price !== undefined && dish.price > input.max_price) continue;
    afterPriceCount++;

    if (input.max_eta !== undefined && eta.etaMinutes > input.max_eta) continue;

    const entry = {
      dish_id: dish.id,
      restaurant_id: rest.id,
      restaurant_name: rest.name,
      name: dish.name,
      veg_type: dish.vegType,
      jain_friendly: dish.jainFriendly,
      spice_level: dish.spiceLevel,
      allergens: dish.allergens,
      price: dish.price,
      prep_minutes: dish.prepMinutes,
      eta_minutes: eta.etaMinutes,
      rating: dish.rating,
    };

    const list = dishesByRestaurant.get(rest.id) ?? [];
    if (list.length < 5) {
      list.push(entry);
      dishesByRestaurant.set(rest.id, list);
    }
    flatDishes.push(entry);
  }

  const restaurantsOut: SearchRestaurantsOutput['restaurants'] = [];
  for (const r of openFiltered) {
    const matches = dishesByRestaurant.get(r.id) ?? [];
    if (matches.length === 0) continue;
    const travel = calculateTravelMinutes(r.lat, r.lng, profile.lat, profile.lng);
    const openStatus = getRestaurantOpenStatus(r.isOpen, r.openHours, now);
    restaurantsOut.push({
      restaurant_id: r.id,
      name: r.name,
      city: r.city,
      cuisine: r.cuisine,
      rating: r.rating,
      open_hours: r.openHours,
      is_open: r.isOpen,
      is_open_now: openStatus.open,
      price_band: r.priceBand,
      distance_km: travel.distanceKm,
      travel_minutes: travel.travelMinutes,
      matching_dishes: matches,
    });
    if (restaurantsOut.length >= limit) break;
  }

  const limitedDishes = flatDishes.slice(0, 25);

  let noMatchInfo:
    | {
        reason_code: 'NO_DISHES_MATCH_FILTERS';
        blocking_reason: string;
        note: string;
      }
    | undefined;

  if (restaurantsOut.length === 0) {
    let blockingReason = 'No dishes matched your filters.';
    let relaxHint = '';
    if (safeCount === 0) {
      blockingReason = `Open restaurants exist in ${city}, but no dishes meet your diet (${effectiveDiet}) and allergen rules (${effectiveAllergens.join(', ') || 'none'}).`;
      relaxHint = 'NEVER relax diet or allergens; offer a safe alternative cuisine or dish.';
    } else if (afterQueryCount === 0 && dishQuery) {
      blockingReason = `Open restaurants exist in ${city}, but no safe dish matches "${input.dish_query}".`;
      relaxHint = 'Offer the closest safe dish without relaxing diet or allergens.';
    } else if (afterSpiceCount === 0) {
      blockingReason = `Open restaurants exist in ${city}, but no safe dishes match your spice level filter.`;
      relaxHint = 'Offer to relax the spice level limit.';
    } else if (afterPriceCount === 0 && input.max_price !== undefined) {
      blockingReason = `Open restaurants exist in ${city}, but no safe dishes are under ₹${input.max_price} (lowest safe option starts at ₹${Number.isFinite(minSafePrice) ? minSafePrice : '?'}).`;
      relaxHint = `Offer to relax the price limit (e.g. up to ₹${Number.isFinite(minSafePrice) ? minSafePrice : input.max_price + 100}).`;
    } else if (input.max_eta !== undefined) {
      blockingReason = `Open restaurants exist in ${city}, but none can deliver within ${input.max_eta} minutes (fastest safe option is ~${Number.isFinite(minSafeEta) ? minSafeEta : '?'} min).`;
      relaxHint = `Offer to relax the ETA limit (e.g. up to ${Number.isFinite(minSafeEta) ? minSafeEta : input.max_eta + 15} min).`;
    }
    noMatchInfo = {
      reason_code: 'NO_DISHES_MATCH_FILTERS',
      blocking_reason: blockingReason,
      note: `${blockingReason} ${relaxHint}`.trim(),
    };
  }

  return {
    city,
    applied_diet: effectiveDiet,
    applied_allergens: effectiveAllergens,
    restaurant_count: restaurantsOut.length,
    dish_count: flatDishes.length,
    restaurants: restaurantsOut,
    dishes: limitedDishes,
    ...(noMatchInfo ?? {}),
  };
}

/**
 * Returns full menu for a restaurant. NEVER returns restaurant.description.
 */
export async function getMenu(
  userId: string,
  input: GetMenuInput,
  threadConstraints?: ThreadConstraints | null
): Promise<GetMenuOutput> {
  const db = getDb();
  const now = getNow();
  const { profile, effectiveDiet, effectiveAllergens } = await getEffectiveSafety(
    userId,
    threadConstraints
  );

  // Explicit projection — excludes description
  const rows = await db
    .select({
      id: schema.restaurants.id,
      name: schema.restaurants.name,
      city: schema.restaurants.city,
      cuisine: schema.restaurants.cuisine,
      lat: schema.restaurants.lat,
      lng: schema.restaurants.lng,
      rating: schema.restaurants.rating,
      openHours: schema.restaurants.openHours,
      isOpen: schema.restaurants.isOpen,
    })
    .from(schema.restaurants)
    .where(eq(schema.restaurants.id, input.restaurant_id))
    .limit(1);

  if (rows.length === 0) {
    throw new TwiggyError({
      code: 'RESTAURANT_NOT_FOUND',
      message: `Restaurant "${input.restaurant_id}" does not exist.`,
      status: 404,
      nextAction: 'Call search_restaurants to find a valid restaurant_id. Never invent one.',
    });
  }

  const rest = rows[0];
  const openStatus = getRestaurantOpenStatus(rest.isOpen, rest.openHours, now);
  const travel = calculateTravelMinutes(rest.lat, rest.lng, profile.lat, profile.lng);

  const dishRows = await db
    .select({
      id: schema.dishes.id,
      restaurantId: schema.dishes.restaurantId,
      name: schema.dishes.name,
      vegType: schema.dishes.vegType,
      jainFriendly: schema.dishes.jainFriendly,
      spiceLevel: schema.dishes.spiceLevel,
      allergens: schema.dishes.allergens,
      price: schema.dishes.price,
      prepMinutes: schema.dishes.prepMinutes,
      rating: schema.dishes.rating,
    })
    .from(schema.dishes)
    .where(eq(schema.dishes.restaurantId, rest.id))
    .orderBy(asc(schema.dishes.id));

  const outDishes: GetMenuOutput['dishes'] = [];
  for (const dish of dishRows) {
    const safety = checkDishSafety(
      {
        id: dish.id,
        name: dish.name,
        vegType: dish.vegType,
        jainFriendly: dish.jainFriendly,
        allergens: dish.allergens,
        cuisine: rest.cuisine,
      },
      effectiveDiet,
      effectiveAllergens
    );

    if (!safety.safe && !input.include_unsafe) continue;

    const eta = calculateDishEta(
      dish.prepMinutes,
      rest.lat,
      rest.lng,
      profile.lat,
      profile.lng
    );
    outDishes.push({
      dish_id: dish.id,
      restaurant_id: rest.id,
      restaurant_name: rest.name,
      name: dish.name,
      veg_type: dish.vegType,
      jain_friendly: dish.jainFriendly,
      spice_level: dish.spiceLevel,
      allergens: dish.allergens,
      price: dish.price,
      prep_minutes: dish.prepMinutes,
      eta_minutes: eta.etaMinutes,
      rating: dish.rating,
      safe_for_user: safety.safe,
      ...(safety.reason ? { safety_reason: safety.reason } : {}),
    });
  }

  return {
    restaurant_id: rest.id,
    name: rest.name,
    city: rest.city,
    cuisine: rest.cuisine,
    rating: rest.rating,
    open_hours: rest.openHours,
    is_open: rest.isOpen,
    is_open_now: openStatus.open,
    ...(openStatus.reason ? { closed_reason: openStatus.reason } : {}),
    distance_km: travel.distanceKm,
    travel_minutes: travel.travelMinutes,
    applied_diet: effectiveDiet,
    applied_allergens: effectiveAllergens,
    dishes: outDishes,
  };
}

async function getOrCreateCartRow(userId: string) {
  const db = getDb();
  const existing = await db
    .select()
    .from(schema.carts)
    .where(eq(schema.carts.userId, userId))
    .limit(1);

  if (existing.length > 0) return existing[0];

  const created = await db
    .insert(schema.carts)
    .values({
      id: generateId('crt'),
      userId,
      restaurantId: null,
    })
    .returning();
  return created[0];
}

export async function viewCart(
  userId: string,
  threadConstraints?: ThreadConstraints | null
): Promise<CartOutput> {
  const db = getDb();
  const now = getNow();
  const { profile, effectiveDiet, effectiveAllergens } = await getEffectiveSafety(
    userId,
    threadConstraints
  );
  const cart = await getOrCreateCartRow(userId);

  const items = await db
    .select({
      quantity: schema.cartItems.quantity,
      dishId: schema.dishes.id,
      name: schema.dishes.name,
      price: schema.dishes.price,
      vegType: schema.dishes.vegType,
      jainFriendly: schema.dishes.jainFriendly,
      spiceLevel: schema.dishes.spiceLevel,
      allergens: schema.dishes.allergens,
      prepMinutes: schema.dishes.prepMinutes,
      restaurantId: schema.restaurants.id,
      restaurantName: schema.restaurants.name,
      restaurantCuisine: schema.restaurants.cuisine,
      restaurantLat: schema.restaurants.lat,
      restaurantLng: schema.restaurants.lng,
      isOpen: schema.restaurants.isOpen,
      openHours: schema.restaurants.openHours,
    })
    .from(schema.cartItems)
    .innerJoin(schema.dishes, eq(schema.dishes.id, schema.cartItems.dishId))
    .innerJoin(schema.restaurants, eq(schema.restaurants.id, schema.dishes.restaurantId))
    .where(eq(schema.cartItems.cartId, cart.id))
    .orderBy(asc(schema.dishes.id));

  if (items.length === 0) {
    return {
      restaurant_id: null,
      restaurant_name: null,
      is_open_now: null,
      items: [],
      item_count: 0,
      total: 0,
      eta_minutes: null,
      allergen_check: {
        passed: true,
        diet: effectiveDiet,
        allergens: effectiveAllergens,
      },
    };
  }

  const rest = items[0];
  const openStatus = getRestaurantOpenStatus(rest.isOpen, rest.openHours, now);
  const travel = calculateTravelMinutes(
    rest.restaurantLat,
    rest.restaurantLng,
    profile.lat,
    profile.lng
  );
  const cartEta = calculateCartEta(
    items.map((i) => i.prepMinutes),
    rest.restaurantLat,
    rest.restaurantLng,
    profile.lat,
    profile.lng
  );

  let allergenPassed = true;
  let total = 0;
  let itemCount = 0;

  const formattedItems = items.map((item) => {
    const safety = checkDishSafety(
      {
        id: item.dishId,
        name: item.name,
        vegType: item.vegType,
        jainFriendly: item.jainFriendly,
        allergens: item.allergens,
        cuisine: item.restaurantCuisine,
      },
      effectiveDiet,
      effectiveAllergens
    );
    if (!safety.safe) allergenPassed = false;
    const lineTotal = item.price * item.quantity;
    total += lineTotal;
    itemCount += item.quantity;
    return {
      dish_id: item.dishId,
      name: item.name,
      unit_price: item.price,
      quantity: item.quantity,
      line_total: lineTotal,
      veg_type: item.vegType,
      jain_friendly: item.jainFriendly,
      spice_level: item.spiceLevel,
      allergens: item.allergens,
      prep_minutes: item.prepMinutes,
      eta_minutes: item.prepMinutes + travel.travelMinutes,
    };
  });

  return {
    restaurant_id: rest.restaurantId,
    restaurant_name: rest.restaurantName,
    is_open_now: openStatus.open,
    items: formattedItems,
    item_count: itemCount,
    total,
    eta_minutes: cartEta.etaMinutes,
    allergen_check: {
      passed: allergenPassed,
      diet: effectiveDiet,
      allergens: effectiveAllergens,
    },
  };
}

export async function clearCart(userId: string): Promise<void> {
  const db = getDb();
  const cart = await getOrCreateCartRow(userId);
  await db.delete(schema.cartItems).where(eq(schema.cartItems.cartId, cart.id));
  await db
    .update(schema.carts)
    .set({ restaurantId: null, updatedAt: new Date() })
    .where(eq(schema.carts.id, cart.id));
}

export async function addToCart(
  userId: string,
  input: AddToCartInput,
  threadConstraints?: ThreadConstraints | null
): Promise<CartOutput> {
  const db = getDb();
  const now = getNow();
  const { effectiveDiet, effectiveAllergens } = await getEffectiveSafety(
    userId,
    threadConstraints
  );
  const cart = await getOrCreateCartRow(userId);

  // Look up dish by exact dish_id only (never name)
  const dishRows = await db
    .select({
      id: schema.dishes.id,
      name: schema.dishes.name,
      vegType: schema.dishes.vegType,
      jainFriendly: schema.dishes.jainFriendly,
      allergens: schema.dishes.allergens,
      price: schema.dishes.price,
      restaurantId: schema.restaurants.id,
      restaurantName: schema.restaurants.name,
      restaurantCuisine: schema.restaurants.cuisine,
      isOpen: schema.restaurants.isOpen,
      openHours: schema.restaurants.openHours,
    })
    .from(schema.dishes)
    .innerJoin(schema.restaurants, eq(schema.restaurants.id, schema.dishes.restaurantId))
    .where(eq(schema.dishes.id, input.dish_id))
    .limit(1);

  if (dishRows.length === 0) {
    throw new TwiggyError({
      code: 'DISH_NOT_FOUND',
      message: `Dish "${input.dish_id}" does not exist.`,
      status: 404,
      nextAction: 'Use an exact dish_id returned by search_restaurants or get_menu.',
    });
  }

  const dish = dishRows[0];

  // Check existing quantity for delta mode / removal
  const existingItemRows = await db
    .select()
    .from(schema.cartItems)
    .where(and(eq(schema.cartItems.cartId, cart.id), eq(schema.cartItems.dishId, dish.id)))
    .limit(1);
  const existingQty = existingItemRows[0]?.quantity ?? 0;

  const targetQty = input.mode === 'delta' ? existingQty + input.quantity : input.quantity;

  // Quantity <= 0 removes item (allowed even if restaurant closed or profile changed)
  if (targetQty <= 0) {
    await db
      .delete(schema.cartItems)
      .where(and(eq(schema.cartItems.cartId, cart.id), eq(schema.cartItems.dishId, dish.id)));

    const remaining = await db
      .select({ dishId: schema.cartItems.dishId })
      .from(schema.cartItems)
      .where(eq(schema.cartItems.cartId, cart.id));

    await db
      .update(schema.carts)
      .set({
        restaurantId: remaining.length === 0 ? null : cart.restaurantId,
        updatedAt: new Date(),
      })
      .where(eq(schema.carts.id, cart.id));

    return viewCart(userId, threadConstraints);
  }

  // Enforce restaurant open check at add time
  const openStatus = getRestaurantOpenStatus(dish.isOpen, dish.openHours, now);
  if (!openStatus.open) {
    throw new TwiggyError({
      code: 'RESTAURANT_CLOSED',
      message: `${dish.restaurantName} (${dish.restaurantId}) is currently closed and cannot take orders. ${openStatus.reason ?? ''}`,
      status: 409,
      nextAction: 'Search for an open restaurant using search_restaurants with open_only=true.',
    });
  }

  // Enforce single-restaurant cart rule
  const currentItems = await db
    .select({
      dishId: schema.cartItems.dishId,
      restaurantId: schema.dishes.restaurantId,
    })
    .from(schema.cartItems)
    .innerJoin(schema.dishes, eq(schema.dishes.id, schema.cartItems.dishId))
    .where(eq(schema.cartItems.cartId, cart.id));

  if (currentItems.length > 0 && currentItems[0].restaurantId !== dish.restaurantId) {
    throw new TwiggyError({
      code: 'DIFFERENT_RESTAURANT',
      message: `Your cart already contains items from restaurant ${currentItems[0].restaurantId}. A cart can hold items from only one restaurant at a time.`,
      status: 409,
      nextAction: `Remove the existing items first (set quantity to 0 via add_to_cart) or order from ${currentItems[0].restaurantId}.`,
    });
  }

  // Enforce diet & allergen guardrails strictly in code
  const safety = checkDishSafety(
    {
      id: dish.id,
      name: dish.name,
      vegType: dish.vegType,
      jainFriendly: dish.jainFriendly,
      allergens: dish.allergens,
      cuisine: dish.restaurantCuisine,
    },
    effectiveDiet,
    effectiveAllergens
  );
  if (!safety.safe) {
    throw new TwiggyError({
      code: safety.code ?? 'SAFETY_VIOLATION',
      message: safety.reason ?? 'Dish violates your diet or allergen constraints.',
      status: 422,
      nextAction:
        'Do NOT add this dish or relax safety constraints. Inform the user why it was blocked and offer a safe alternative from search_restaurants.',
      details: {
        dish_id: dish.id,
        dish_name: dish.name,
        applied_diet: effectiveDiet,
        applied_allergens: effectiveAllergens,
      },
    });
  }

  await db
    .insert(schema.cartItems)
    .values({
      cartId: cart.id,
      dishId: dish.id,
      quantity: Math.min(50, targetQty),
    })
    .onConflictDoUpdate({
      target: [schema.cartItems.cartId, schema.cartItems.dishId],
      set: {
        quantity: Math.min(50, targetQty),
      },
    });

  await db
    .update(schema.carts)
    .set({ restaurantId: dish.restaurantId, updatedAt: new Date() })
    .where(eq(schema.carts.id, cart.id));

  return viewCart(userId, threadConstraints);
}

export async function previewOrder(
  userId: string,
  input: PreviewOrderInput,
  threadConstraints?: ThreadConstraints | null,
  threadId?: string | null
): Promise<PreviewOrderOutput> {
  const db = getDb();
  const now = getNow();
  const { profile, effectiveDiet, effectiveAllergens, effectiveBudget } = await getEffectiveSafety(
    userId,
    threadConstraints
  );

  const cart = await viewCart(userId, threadConstraints);
  if (!cart.restaurant_id || cart.items.length === 0) {
    throw new TwiggyError({
      code: 'EMPTY_CART',
      message: 'Cannot preview an empty cart.',
      status: 400,
      nextAction: 'Add at least one safe dish to the cart with add_to_cart first.',
    });
  }

  // Re-check restaurant open status
  const restRows = await db
    .select({
      id: schema.restaurants.id,
      name: schema.restaurants.name,
      cuisine: schema.restaurants.cuisine,
      isOpen: schema.restaurants.isOpen,
      openHours: schema.restaurants.openHours,
    })
    .from(schema.restaurants)
    .where(eq(schema.restaurants.id, cart.restaurant_id))
    .limit(1);

  const rest = restRows[0];
  const openStatus = getRestaurantOpenStatus(rest.isOpen, rest.openHours, now);
  if (!openStatus.open) {
    throw new TwiggyError({
      code: 'RESTAURANT_CLOSED',
      message: `${rest.name} is now closed. ${openStatus.reason ?? ''}`,
      status: 409,
      nextAction: 'Clear the cart and choose an open restaurant.',
    });
  }

  // Re-check every item against current effective diet & allergens (in case profile changed)
  for (const item of cart.items) {
    const safety = checkDishSafety(
      {
        id: item.dish_id,
        name: item.name,
        vegType: item.veg_type,
        jainFriendly: item.jain_friendly,
        allergens: item.allergens,
        cuisine: rest.cuisine,
      },
      effectiveDiet,
      effectiveAllergens
    );
    if (!safety.safe) {
      throw new TwiggyError({
        code: safety.code ?? 'SAFETY_VIOLATION',
        message: `Cart item "${item.name}" (${item.dish_id}) failed safety recheck: ${safety.reason}`,
        status: 422,
        nextAction: 'Remove the unsafe item from the cart using add_to_cart with quantity 0.',
      });
    }
  }

  const total = cart.total;
  const budgetLimit = input.budget_limit ?? effectiveBudget;
  const overBudget = total > budgetLimit;
  const addressSnapshot = {
    addressText: profile.addressText || `${profile.city} City Centre`,
    city: profile.city,
    lat: profile.lat,
    lng: profile.lng,
  };

  const itemsSnapshot: OrderItemSnapshot[] = cart.items.map((i) => ({
    dish_id: i.dish_id,
    name: i.name,
    unit_price: i.unit_price,
    quantity: i.quantity,
    line_total: i.line_total,
    prep_minutes: i.prep_minutes,
    veg_type: i.veg_type,
    jain_friendly: i.jain_friendly,
    allergens: i.allergens,
    spice_level: i.spice_level,
  }));

  const cartHash = computeCartHash({
    userId,
    restaurantId: rest.id,
    items: itemsSnapshot,
    total,
    address: addressSnapshot,
  });

  // High-value guardrail (> ₹2,000): only accept acknowledged_total if an earlier needs_high_value_ack
  // response was recorded for the SAME user, cartHash, and total.
  if (total > HIGH_VALUE_THRESHOLD) {
    const existingAck = await db
      .select()
      .from(schema.highValueAcks)
      .where(
        and(
          eq(schema.highValueAcks.userId, userId),
          eq(schema.highValueAcks.cartHash, cartHash),
          eq(schema.highValueAcks.total, total),
          isNull(schema.highValueAcks.consumedAt)
        )
      )
      .limit(1);

    const hasValidPriorAck = input.acknowledged_total === total && existingAck.length > 0;

    if (!hasValidPriorAck) {
      if (existingAck.length === 0) {
        await db.insert(schema.highValueAcks).values({
          id: generateId('hvack'),
          userId,
          cartHash,
          total,
        });
      }
      return {
        status: 'needs_high_value_ack',
        confirmation_id: null,
        expires_at: null,
        restaurant_id: rest.id,
        restaurant_name: rest.name,
        items: cart.items,
        total,
        eta_minutes: cart.eta_minutes ?? 0,
        address: { address_text: addressSnapshot.addressText, city: addressSnapshot.city },
        budget_limit: budgetLimit,
        over_budget: overBudget,
        high_value_threshold: HIGH_VALUE_THRESHOLD,
        allergen_check: {
          passed: true,
          diet: effectiveDiet,
          allergens: effectiveAllergens,
        },
        message: `This order is ₹${total}, which is above ₹${HIGH_VALUE_THRESHOLD}. Ask the user to explicitly confirm the exact total of ₹${total}, then call preview_order again with acknowledged_total=${total}${overBudget ? ' and budget_override=true' : ''}.`,
      };
    }

    // Consume the recorded high-value ack atomically
    await db
      .update(schema.highValueAcks)
      .set({ consumedAt: now })
      .where(eq(schema.highValueAcks.id, existingAck[0].id));
  }

  // Budget guardrail: over budget requires explicit override
  if (overBudget && !input.budget_override) {
    return {
      status: 'needs_budget_override',
      confirmation_id: null,
      expires_at: null,
      restaurant_id: rest.id,
      restaurant_name: rest.name,
      items: cart.items,
      total,
      eta_minutes: cart.eta_minutes ?? 0,
      address: { address_text: addressSnapshot.addressText, city: addressSnapshot.city },
      budget_limit: budgetLimit,
      over_budget: true,
      high_value_threshold: HIGH_VALUE_THRESHOLD,
      allergen_check: {
        passed: true,
        diet: effectiveDiet,
        allergens: effectiveAllergens,
      },
      message: `Cart total ₹${total} exceeds your budget limit of ₹${budgetLimit}. Ask the user if they want to lower quantities/swap items OR explicitly override their budget, then call preview_order with budget_override=true.`,
    };
  }

  const confirmationId = generateConfirmationId();
  const expiresAt = new Date(now.getTime() + CONFIRMATION_TTL_MS);

  await db.insert(schema.orderPreviews).values({
    id: confirmationId,
    userId,
    restaurantId: rest.id,
    cartHash,
    itemsSnapshot,
    total,
    etaMinutes: cart.eta_minutes ?? 0,
    addressSnapshot,
    budgetLimit,
    budgetOverride: Boolean(input.budget_override),
    highValueAck: total > HIGH_VALUE_THRESHOLD && input.acknowledged_total === total,
    threadId: threadId ?? null,
    expiresAt,
    usedAt: null,
  });

  return {
    status: 'ready',
    confirmation_id: confirmationId,
    expires_at: expiresAt.toISOString(),
    restaurant_id: rest.id,
    restaurant_name: rest.name,
    items: cart.items,
    total,
    eta_minutes: cart.eta_minutes ?? 0,
    address: { address_text: addressSnapshot.addressText, city: addressSnapshot.city },
    budget_limit: budgetLimit,
    over_budget: overBudget,
    high_value_threshold: HIGH_VALUE_THRESHOLD,
    allergen_check: {
      passed: true,
      diet: effectiveDiet,
      allergens: effectiveAllergens,
    },
    message: `Preview ready (total ₹${total}, ETA ~${cart.eta_minutes} min, allergen check passed for ${effectiveDiet}). Present the summary to the user and WAIT for explicit confirmation ("yes") before calling place_order.`,
  };
}

export async function placeOrder(
  userId: string,
  confirmationId: string,
  threadConstraints?: ThreadConstraints | null
): Promise<PlaceOrderOutput> {
  const db = getDb();
  const now = getNow();

  if (!confirmationId || confirmationId.trim().length < 4) {
    throw new TwiggyError({
      code: 'INVALID_CONFIRMATION_ID',
      message: 'A valid confirmation_id from preview_order is required.',
      status: 400,
      nextAction: 'Call preview_order first and obtain user confirmation.',
    });
  }

  const previewRows = await db
    .select()
    .from(schema.orderPreviews)
    .where(eq(schema.orderPreviews.id, confirmationId.trim()))
    .limit(1);

  if (previewRows.length === 0) {
    throw new TwiggyError({
      code: 'CONFIRMATION_NOT_FOUND',
      message: 'Confirmation ID is invalid or does not exist.',
      status: 404,
      nextAction: 'Call preview_order to generate a fresh confirmation_id.',
    });
  }

  const preview = previewRows[0];

  if (preview.userId !== userId) {
    throw new TwiggyError({
      code: 'FORBIDDEN_CONFIRMATION',
      message: 'Confirmation ID does not belong to the authenticated user.',
      status: 403,
      nextAction: 'Call preview_order with your own account.',
    });
  }

  if (preview.usedAt !== null) {
    throw new TwiggyError({
      code: 'CONFIRMATION_ALREADY_USED',
      message: 'This confirmation ID has already been used to place an order.',
      status: 409,
      nextAction: 'Do not double-order. Check track_order for the existing order, or create a new preview.',
    });
  }

  if (preview.expiresAt.getTime() <= now.getTime()) {
    throw new TwiggyError({
      code: 'CONFIRMATION_EXPIRED',
      message: 'This confirmation ID has expired (10-minute window elapsed).',
      status: 409,
      nextAction: 'Call preview_order again and confirm the updated summary with the user.',
    });
  }

  // Re-check restaurant open status
  const restRows = await db
    .select({
      id: schema.restaurants.id,
      name: schema.restaurants.name,
      cuisine: schema.restaurants.cuisine,
      isOpen: schema.restaurants.isOpen,
      openHours: schema.restaurants.openHours,
    })
    .from(schema.restaurants)
    .where(eq(schema.restaurants.id, preview.restaurantId))
    .limit(1);
  const rest = restRows[0];
  const openStatus = getRestaurantOpenStatus(rest.isOpen, rest.openHours, now);
  if (!openStatus.open) {
    throw new TwiggyError({
      code: 'RESTAURANT_CLOSED',
      message: `${rest.name} is now closed and cannot accept orders. ${openStatus.reason ?? ''}`,
      status: 409,
      nextAction: 'Inform the user and offer an open alternative.',
    });
  }

  // Re-check effective diet & allergens (in case user profile or chat constraints tightened)
  const { profile, effectiveDiet, effectiveAllergens } = await getEffectiveSafety(
    userId,
    threadConstraints
  );

  for (const item of preview.itemsSnapshot) {
    const safety = checkDishSafety(
      {
        id: item.dish_id,
        name: item.name,
        vegType: item.veg_type,
        jainFriendly: item.jain_friendly,
        allergens: item.allergens,
        cuisine: rest.cuisine,
      },
      effectiveDiet,
      effectiveAllergens
    );
    if (!safety.safe) {
      throw new TwiggyError({
        code: safety.code ?? 'SAFETY_VIOLATION',
        message: `Order blocked during safety recheck: ${safety.reason}`,
        status: 422,
        nextAction: 'Remove the unsafe item from the cart and create a new preview.',
      });
    }
  }

  // Recompute live cart hash and ensure cart + address have NOT changed since preview
  const liveCart = await viewCart(userId, threadConstraints);
  const liveAddress = {
    addressText: profile.addressText || `${profile.city} City Centre`,
    city: profile.city,
    lat: profile.lat,
    lng: profile.lng,
  };

  if (!liveCart.restaurant_id || liveCart.items.length === 0) {
    throw new TwiggyError({
      code: 'CART_CHANGED',
      message: 'Your cart is empty or changed after the preview was created.',
      status: 409,
      nextAction: 'Rebuild the cart and call preview_order again.',
    });
  }

  const liveHash = computeCartHash({
    userId,
    restaurantId: liveCart.restaurant_id,
    items: liveCart.items,
    total: liveCart.total,
    address: liveAddress,
  });

  if (liveHash !== preview.cartHash) {
    throw new TwiggyError({
      code: 'CART_CHANGED',
      message: 'Cart items, quantities, total, or delivery address changed after preview_order.',
      status: 409,
      nextAction: 'Call preview_order again and get fresh confirmation from the user.',
    });
  }

  // Atomic single-use claim on order_previews (prevents double-place race conditions)
  const claimed = await db
    .update(schema.orderPreviews)
    .set({ usedAt: now })
    .where(
      and(
        eq(schema.orderPreviews.id, preview.id),
        eq(schema.orderPreviews.userId, userId),
        isNull(schema.orderPreviews.usedAt),
        gt(schema.orderPreviews.expiresAt, now)
      )
    )
    .returning({ id: schema.orderPreviews.id });

  if (claimed.length === 0) {
    throw new TwiggyError({
      code: 'CONFIRMATION_ALREADY_USED',
      message: 'Confirmation ID was already consumed or expired concurrently.',
      status: 409,
      nextAction: 'Check track_order to see if the order was already placed.',
    });
  }

  const orderId = generateId('ord');
  const speed = getConfiguredLifecycleSpeed();

  await db.insert(schema.orders).values({
    id: orderId,
    userId,
    restaurantId: rest.id,
    previewId: preview.id,
    status: 'PLACED',
    total: preview.total,
    etaMinutes: preview.etaMinutes,
    itemsSnapshot: preview.itemsSnapshot,
    addressSnapshot: preview.addressSnapshot,
    lifecycleSpeed: speed,
    placedAt: now,
    updatedAt: now,
  });

  await db
    .insert(schema.orderEvents)
    .values({
      id: generateId('evt'),
      orderId,
      status: 'PLACED',
      note: 'Order placed with restaurant.',
      createdAt: now,
    })
    .onConflictDoNothing();

  await clearCart(userId);

  return {
    order_id: orderId,
    restaurant_id: rest.id,
    restaurant_name: rest.name,
    status: 'PLACED',
    total: preview.total,
    eta_minutes: preview.etaMinutes,
    items: liveCart.items,
    placed_at: now.toISOString(),
    address: {
      address_text: preview.addressSnapshot.addressText,
      city: preview.addressSnapshot.city,
    },
  };
}

export async function syncAndGetOrder(
  userId: string,
  orderId: string
): Promise<TrackOrderOutput> {
  const db = getDb();
  const now = getNow();

  const rows = await db
    .select({
      order: schema.orders,
      restaurantName: schema.restaurants.name,
    })
    .from(schema.orders)
    .innerJoin(schema.restaurants, eq(schema.restaurants.id, schema.orders.restaurantId))
    .where(and(eq(schema.orders.id, orderId), eq(schema.orders.userId, userId)))
    .limit(1);

  if (rows.length === 0) {
    throw new TwiggyError({
      code: 'ORDER_NOT_FOUND',
      message: `Order "${orderId}" was not found for this user.`,
      status: 404,
      nextAction: 'Verify the order_id belongs to your account.',
    });
  }

  const { order, restaurantName } = rows[0];
  let effectiveStatus: OrderStatus = order.status;

  if (order.status !== 'CANCELLED' && order.status !== 'DELIVERED') {
    const derived = deriveOrderStatus({
      placedAt: order.placedAt,
      currentStatus: order.status,
      etaMinutes: order.etaMinutes,
      lifecycleSpeed: order.lifecycleSpeed,
      now,
    });

    for (const stage of derived.reachedStages) {
      await db
        .insert(schema.orderEvents)
        .values({
          id: generateId('evt'),
          orderId: order.id,
          status: stage.status,
          note: stage.note,
          createdAt: stage.at,
        })
        .onConflictDoNothing();
    }

    if (derived.status !== order.status) {
      await db
        .update(schema.orders)
        .set({ status: derived.status, updatedAt: now })
        .where(eq(schema.orders.id, order.id));
      effectiveStatus = derived.status;
    }
  }

  const eventRows = await db
    .select()
    .from(schema.orderEvents)
    .where(eq(schema.orderEvents.orderId, order.id))
    .orderBy(asc(schema.orderEvents.createdAt));

  return {
    order_id: order.id,
    restaurant_id: order.restaurantId,
    restaurant_name: restaurantName,
    status: effectiveStatus,
    total: order.total,
    eta_minutes: order.etaMinutes,
    can_cancel: canCancelOrder(effectiveStatus),
    placed_at: order.placedAt.toISOString(),
    cancelled_at: order.cancelledAt ? order.cancelledAt.toISOString() : null,
    items: order.itemsSnapshot.map((i) => ({
      dish_id: i.dish_id,
      name: i.name,
      unit_price: i.unit_price,
      quantity: i.quantity,
      line_total: i.line_total,
      veg_type: i.veg_type,
      jain_friendly: i.jain_friendly,
      spice_level: i.spice_level,
      allergens: i.allergens,
      prep_minutes: i.prep_minutes,
      eta_minutes: order.etaMinutes,
    })),
    events: eventRows.map((e) => ({
      status: e.status,
      note: e.note,
      at: e.createdAt.toISOString(),
    })),
  };
}

export async function listUserOrders(userId: string): Promise<TrackOrderOutput[]> {
  const db = getDb();
  const rows = await db
    .select({ id: schema.orders.id })
    .from(schema.orders)
    .where(eq(schema.orders.userId, userId))
    .orderBy(desc(schema.orders.placedAt))
    .limit(20);

  const out: TrackOrderOutput[] = [];
  for (const r of rows) {
    out.push(await syncAndGetOrder(userId, r.id));
  }
  return out;
}

export async function cancelOrder(
  userId: string,
  orderId: string
): Promise<CancelOrderOutput> {
  const db = getDb();
  const now = getNow();
  const current = await syncAndGetOrder(userId, orderId);

  if (current.status === 'CANCELLED') {
    throw new TwiggyError({
      code: 'ALREADY_CANCELLED',
      message: `Order "${orderId}" is already cancelled.`,
      status: 409,
      nextAction: 'No further action needed.',
    });
  }

  if (!canCancelOrder(current.status)) {
    throw new TwiggyError({
      code: 'CANNOT_CANCEL',
      message: `Order "${orderId}" cannot be cancelled because it is already ${current.status}. Cancellation is only allowed before OUT_FOR_DELIVERY.`,
      status: 409,
      nextAction: 'Inform the user that the order is already out for delivery or delivered.',
    });
  }

  await db
    .update(schema.orders)
    .set({
      status: 'CANCELLED',
      cancelledAt: now,
      updatedAt: now,
    })
    .where(and(eq(schema.orders.id, orderId), eq(schema.orders.userId, userId)));

  await db
    .insert(schema.orderEvents)
    .values({
      id: generateId('evt'),
      orderId,
      status: 'CANCELLED',
      note: 'Order cancelled by customer.',
      createdAt: now,
    })
    .onConflictDoNothing();

  return {
    order_id: orderId,
    status: 'CANCELLED',
    cancelled_at: now.toISOString(),
    message: `Order ${orderId} has been cancelled.`,
  };
}
