import { and, desc, eq, ilike } from 'drizzle-orm';
import { getDb, schema } from '@/db';
import type { DietType, ThreadConstraints } from '@/db/schema';
import { createApiToken, hashPassword } from '@/lib/auth';
import { generateId } from '@/lib/confirmation';
import { TwiggyError } from '@/lib/errors';
import { normalizeAllergenList, tightenAllergens, tightenDiet } from '@/lib/safety';

export interface UserProfileRecord {
  userId: string;
  addressText: string;
  city: string;
  lat: number;
  lng: number;
  diet: DietType;
  allergens: string[];
  defaultBudget: number;
  updatedAt: Date;
}

export async function getCityCenter(cityInput: string): Promise<{
  city: string;
  lat: number;
  lng: number;
}> {
  const db = getDb();
  const trimmed = cityInput.trim();
  const rows = await db
    .select({
      city: schema.restaurants.city,
      lat: schema.restaurants.lat,
      lng: schema.restaurants.lng,
    })
    .from(schema.restaurants)
    .where(ilike(schema.restaurants.city, trimmed));

  if (rows.length === 0) {
    const allCities = await db
      .selectDistinct({ city: schema.restaurants.city })
      .from(schema.restaurants);
    const available = allCities.map((c) => c.city).sort().join(', ');
    throw new TwiggyError({
      code: 'INVALID_CITY',
      message: `Unknown city "${cityInput}". Available cities: ${available}.`,
      status: 400,
      nextAction: `Choose one of: ${available}.`,
    });
  }

  const avgLat = rows.reduce((sum, r) => sum + r.lat, 0) / rows.length;
  const avgLng = rows.reduce((sum, r) => sum + r.lng, 0) / rows.length;

  return {
    city: rows[0].city,
    lat: Number(avgLat.toFixed(6)),
    lng: Number(avgLng.toFixed(6)),
  };
}

export async function createUserWithProfile(params: {
  email: string;
  password: string;
  name?: string;
  city?: string;
  addressText?: string;
  lat?: number;
  lng?: number;
  diet?: DietType;
  allergens?: string[];
  defaultBudget?: number;
  isEval?: boolean;
}) {
  const db = getDb();
  const normalizedEmail = params.email.trim().toLowerCase();

  const existing = await db
    .select({ id: schema.users.id })
    .from(schema.users)
    .where(eq(schema.users.email, normalizedEmail))
    .limit(1);

  if (existing.length > 0) {
    throw new TwiggyError({
      code: 'EMAIL_EXISTS',
      message: 'An account with this email already exists.',
      status: 409,
      nextAction: 'Log in instead or use a different email address.',
    });
  }

  const center = await getCityCenter(params.city ?? 'Bengaluru');
  const userId = generateId('usr');
  const passwordHash = await hashPassword(params.password);

  await db.insert(schema.users).values({
    id: userId,
    email: normalizedEmail,
    passwordHash,
    name: params.name?.trim() || normalizedEmail.split('@')[0],
    isEval: Boolean(params.isEval),
  });

  const allergens = normalizeAllergenList(params.allergens ?? []);
  const finalAddress = params.addressText?.trim() || `${center.city} City Centre`;
  const finalLat = params.lat ?? center.lat;
  const finalLng = params.lng ?? center.lng;

  await db.insert(schema.profiles).values({
    userId,
    addressText: finalAddress,
    city: center.city,
    lat: finalLat,
    lng: finalLng,
    diet: params.diet ?? 'veg',
    allergens,
    defaultBudget: params.defaultBudget ?? 500,
  });

  await db.insert(schema.carts).values({
    id: generateId('crt'),
    userId,
    restaurantId: null,
  });

  const token = await createApiToken(userId, params.isEval ? 'eval' : 'default');
  return {
    userId,
    email: normalizedEmail,
    name: params.name?.trim() || normalizedEmail.split('@')[0],
    city: center.city,
    addressText: finalAddress,
    lat: finalLat,
    lng: finalLng,
    diet: params.diet ?? 'veg',
    allergens,
    defaultBudget: params.defaultBudget ?? 500,
    token,
  };
}

export async function getUserProfile(userId: string): Promise<UserProfileRecord> {
  const db = getDb();
  const rows = await db
    .select()
    .from(schema.profiles)
    .where(eq(schema.profiles.userId, userId))
    .limit(1);

  if (rows.length === 0) {
    throw new TwiggyError({
      code: 'PROFILE_NOT_FOUND',
      message: 'User profile not found.',
      status: 404,
      nextAction: 'Update your profile before ordering.',
    });
  }
  return rows[0];
}

export async function updateUserProfile(
  userId: string,
  input: {
    addressText?: string;
    city?: string;
    lat?: number;
    lng?: number;
    diet?: DietType;
    allergens?: string[];
    defaultBudget?: number;
  }
): Promise<UserProfileRecord> {
  const db = getDb();
  const current = await getUserProfile(userId);

  let city = current.city;
  let lat = current.lat;
  let lng = current.lng;
  let addressText = input.addressText !== undefined ? input.addressText.trim() : current.addressText;

  if (input.city && input.city.trim().toLowerCase() !== current.city.toLowerCase()) {
    const center = await getCityCenter(input.city);
    city = center.city;
    lat = input.lat ?? center.lat;
    lng = input.lng ?? center.lng;
    if (input.addressText === undefined) {
      addressText = `${center.city} City Centre`;
    }
  } else {
    if (input.lat !== undefined) lat = input.lat;
    if (input.lng !== undefined) lng = input.lng;
  }

  const nextAllergens =
    input.allergens !== undefined
      ? normalizeAllergenList(input.allergens)
      : current.allergens;

  const updated = await db
    .update(schema.profiles)
    .set({
      addressText,
      city,
      lat,
      lng,
      diet: input.diet ?? current.diet,
      allergens: nextAllergens,
      defaultBudget: input.defaultBudget ?? current.defaultBudget,
      updatedAt: new Date(),
    })
    .where(eq(schema.profiles.userId, userId))
    .returning();

  return updated[0];
}

/**
 * Returns effective diet, allergens, and budget merging profile with chat-thread tightenings.
 * Chat constraints can NEVER loosen profile safety rules.
 */
export async function getEffectiveSafety(
  userId: string,
  threadConstraints?: ThreadConstraints | null
): Promise<{
  profile: UserProfileRecord;
  effectiveDiet: DietType;
  effectiveAllergens: string[];
  effectiveBudget: number;
}> {
  const profile = await getUserProfile(userId);
  const effectiveDiet = tightenDiet(profile.diet, threadConstraints?.diet);
  const effectiveAllergens = tightenAllergens(profile.allergens, threadConstraints?.allergens);
  const effectiveBudget =
    threadConstraints?.budget && threadConstraints.budget > 0
      ? threadConstraints.budget
      : profile.defaultBudget;

  return {
    profile,
    effectiveDiet,
    effectiveAllergens,
    effectiveBudget,
  };
}

/**
 * Bonus: Preference memory from past non-cancelled orders ("your usual?").
 */
export async function getUserPreferenceMemory(userId: string): Promise<{
  totalOrders: number;
  favoriteRestaurant: { restaurant_id: string; name: string; count: number } | null;
  topDishes: Array<{ dish_id: string; name: string; restaurant_id: string; count: number }>;
  avgOrderTotal: number | null;
}> {
  const db = getDb();
  const pastOrders = await db
    .select({
      restaurantId: schema.orders.restaurantId,
      restaurantName: schema.restaurants.name,
      total: schema.orders.total,
      itemsSnapshot: schema.orders.itemsSnapshot,
      status: schema.orders.status,
    })
    .from(schema.orders)
    .innerJoin(schema.restaurants, eq(schema.restaurants.id, schema.orders.restaurantId))
    .where(and(eq(schema.orders.userId, userId)))
    .orderBy(desc(schema.orders.placedAt))
    .limit(20);

  const valid = pastOrders.filter((o) => o.status !== 'CANCELLED');
  if (valid.length === 0) {
    return {
      totalOrders: 0,
      favoriteRestaurant: null,
      topDishes: [],
      avgOrderTotal: null,
    };
  }

  const restCounts = new Map<string, { restaurant_id: string; name: string; count: number }>();
  const dishCounts = new Map<
    string,
    { dish_id: string; name: string; restaurant_id: string; count: number }
  >();

  let totalSum = 0;
  for (const ord of valid) {
    totalSum += ord.total;
    const rc = restCounts.get(ord.restaurantId) ?? {
      restaurant_id: ord.restaurantId,
      name: ord.restaurantName,
      count: 0,
    };
    rc.count += 1;
    restCounts.set(ord.restaurantId, rc);

    for (const item of ord.itemsSnapshot) {
      const dc = dishCounts.get(item.dish_id) ?? {
        dish_id: item.dish_id,
        name: item.name,
        restaurant_id: ord.restaurantId,
        count: 0,
      };
      dc.count += item.quantity;
      dishCounts.set(item.dish_id, dc);
    }
  }

  const favoriteRestaurant =
    [...restCounts.values()].sort((a, b) => b.count - a.count)[0] ?? null;
  const topDishes = [...dishCounts.values()].sort((a, b) => b.count - a.count).slice(0, 3);

  return {
    totalOrders: valid.length,
    favoriteRestaurant,
    topDishes,
    avgOrderTotal: Math.round(totalSum / valid.length),
  };
}
