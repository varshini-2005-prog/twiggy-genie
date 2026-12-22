import crypto from 'node:crypto';
import { asc, eq } from 'drizzle-orm';
import { getDb, schema } from '@/db';
import type { OrderItemSnapshot } from '@/db/schema';
import { getNow, getRestaurantOpenStatus } from '@/lib/clock';
import { generateId } from '@/lib/confirmation';
import { TwiggyError } from '@/lib/errors';
import { calculateCartEta } from '@/lib/eta';
import { getConfiguredLifecycleSpeed } from '@/lib/lifecycle';
import { checkDishSafety } from '@/lib/safety';
import { getUserProfile } from './user-service';

function makeShareCode(): string {
  return crypto.randomBytes(4).toString('hex').toUpperCase();
}

export async function createGroupOrder(hostUserId: string, title = 'Team lunch order') {
  const db = getDb();
  const id = generateId('grp');
  const code = makeShareCode();
  const [created] = await db
    .insert(schema.groupOrders)
    .values({
      id,
      code,
      hostUserId,
      title: title.trim().slice(0, 80) || 'Team lunch order',
      status: 'OPEN',
    })
    .returning();
  return created;
}

export async function getGroupOrderByCode(code: string) {
  const db = getDb();
  const normalized = code.trim().toUpperCase();
  const rows = await db
    .select()
    .from(schema.groupOrders)
    .where(eq(schema.groupOrders.code, normalized))
    .limit(1);
  if (rows.length === 0) {
    throw new TwiggyError({
      code: 'GROUP_NOT_FOUND',
      message: `Group order "${code}" does not exist.`,
      status: 404,
      nextAction: 'Check the share link code.',
    });
  }
  const group = rows[0];

  const items = await db
    .select({
      id: schema.groupOrderItems.id,
      userId: schema.groupOrderItems.userId,
      memberName: schema.groupOrderItems.memberName,
      dishId: schema.groupOrderItems.dishId,
      quantity: schema.groupOrderItems.quantity,
      dietSnapshot: schema.groupOrderItems.dietSnapshot,
      allergensSnapshot: schema.groupOrderItems.allergensSnapshot,
      dishName: schema.dishes.name,
      price: schema.dishes.price,
      vegType: schema.dishes.vegType,
      jainFriendly: schema.dishes.jainFriendly,
      prepMinutes: schema.dishes.prepMinutes,
      allergens: schema.dishes.allergens,
      spiceLevel: schema.dishes.spiceLevel,
      restaurantId: schema.restaurants.id,
      restaurantName: schema.restaurants.name,
    })
    .from(schema.groupOrderItems)
    .innerJoin(schema.dishes, eq(schema.dishes.id, schema.groupOrderItems.dishId))
    .innerJoin(schema.restaurants, eq(schema.restaurants.id, schema.dishes.restaurantId))
    .where(eq(schema.groupOrderItems.groupOrderId, group.id))
    .orderBy(asc(schema.groupOrderItems.createdAt));

  const total = items.reduce((sum, i) => sum + i.price * i.quantity, 0);

  return {
    id: group.id,
    code: group.code,
    title: group.title,
    status: group.status,
    hostUserId: group.hostUserId,
    restaurantId: group.restaurantId,
    restaurantName: items[0]?.restaurantName ?? null,
    placedOrderId: group.placedOrderId,
    total,
    items: items.map((i) => ({
      id: i.id,
      user_id: i.userId,
      member_name: i.memberName,
      dish_id: i.dishId,
      dish_name: i.dishName,
      unit_price: i.price,
      quantity: i.quantity,
      line_total: i.price * i.quantity,
      diet_snapshot: i.dietSnapshot,
      allergens_snapshot: i.allergensSnapshot,
    })),
  };
}

export async function addGroupOrderItem(params: {
  code: string;
  userId: string;
  memberName: string;
  dishId: string;
  quantity: number;
}) {
  const db = getDb();
  const now = getNow();
  const group = await getGroupOrderByCode(params.code);

  if (group.status !== 'OPEN') {
    throw new TwiggyError({
      code: 'GROUP_CLOSED',
      message: 'This group order is no longer open for new items.',
      status: 409,
    });
  }

  const profile = await getUserProfile(params.userId);
  const dishRows = await db
    .select({
      dish: schema.dishes,
      restaurant: {
        id: schema.restaurants.id,
        name: schema.restaurants.name,
        cuisine: schema.restaurants.cuisine,
        isOpen: schema.restaurants.isOpen,
        openHours: schema.restaurants.openHours,
      },
    })
    .from(schema.dishes)
    .innerJoin(schema.restaurants, eq(schema.restaurants.id, schema.dishes.restaurantId))
    .where(eq(schema.dishes.id, params.dishId))
    .limit(1);

  if (dishRows.length === 0) {
    throw new TwiggyError({
      code: 'DISH_NOT_FOUND',
      message: `Dish "${params.dishId}" not found.`,
      status: 404,
    });
  }

  const { dish, restaurant } = dishRows[0];
  const openStatus = getRestaurantOpenStatus(restaurant.isOpen, restaurant.openHours, now);
  if (!openStatus.open) {
    throw new TwiggyError({
      code: 'RESTAURANT_CLOSED',
      message: `${restaurant.name} is currently closed.`,
      status: 409,
    });
  }

  if (group.restaurantId && group.restaurantId !== restaurant.id) {
    throw new TwiggyError({
      code: 'DIFFERENT_RESTAURANT',
      message: `This group order is locked to restaurant ${group.restaurantId}.`,
      status: 409,
    });
  }

  // Enforce THIS guest's own diet & allergens for THEIR items
  const safety = checkDishSafety(
    {
      id: dish.id,
      name: dish.name,
      vegType: dish.vegType,
      jainFriendly: dish.jainFriendly,
      allergens: dish.allergens,
      cuisine: restaurant.cuisine,
    },
    profile.diet,
    profile.allergens
  );
  if (!safety.safe) {
    throw new TwiggyError({
      code: safety.code ?? 'SAFETY_VIOLATION',
      message: `Blocked for ${params.memberName}: ${safety.reason}`,
      status: 422,
    });
  }

  await db.insert(schema.groupOrderItems).values({
    id: generateId('gi'),
    groupOrderId: group.id,
    userId: params.userId,
    memberName: params.memberName.trim().slice(0, 60) || 'Guest',
    dishId: dish.id,
    quantity: Math.max(1, Math.min(20, Math.round(params.quantity))),
    dietSnapshot: profile.diet,
    allergensSnapshot: profile.allergens,
  });

  if (!group.restaurantId) {
    await db
      .update(schema.groupOrders)
      .set({ restaurantId: restaurant.id, updatedAt: now })
      .where(eq(schema.groupOrders.id, group.id));
  }

  return getGroupOrderByCode(params.code);
}

export async function placeGroupOrder(code: string, requesterUserId: string) {
  const db = getDb();
  const now = getNow();
  const group = await getGroupOrderByCode(code);

  if (group.hostUserId !== requesterUserId) {
    throw new TwiggyError({
      code: 'HOST_ONLY',
      message: 'Only the group order host can place the final order.',
      status: 403,
      nextAction: 'Ask the host to confirm and place the order.',
    });
  }
  if (group.status !== 'OPEN') {
    throw new TwiggyError({
      code: 'GROUP_CLOSED',
      message: 'Group order has already been placed or closed.',
      status: 409,
    });
  }
  if (!group.restaurantId || group.items.length === 0) {
    throw new TwiggyError({
      code: 'EMPTY_GROUP',
      message: 'Group order has no items yet.',
      status: 400,
    });
  }

  const hostProfile = await getUserProfile(requesterUserId);
  const restRows = await db
    .select({
      id: schema.restaurants.id,
      name: schema.restaurants.name,
      lat: schema.restaurants.lat,
      lng: schema.restaurants.lng,
      isOpen: schema.restaurants.isOpen,
      openHours: schema.restaurants.openHours,
    })
    .from(schema.restaurants)
    .where(eq(schema.restaurants.id, group.restaurantId))
    .limit(1);
  const rest = restRows[0];
  const openStatus = getRestaurantOpenStatus(rest.isOpen, rest.openHours, now);
  if (!openStatus.open) {
    throw new TwiggyError({
      code: 'RESTAURANT_CLOSED',
      message: `${rest.name} is currently closed.`,
      status: 409,
    });
  }

  const dishRows = await db
    .select()
    .from(schema.dishes)
    .where(eq(schema.dishes.restaurantId, rest.id));
  const dishMap = new Map(dishRows.map((d) => [d.id, d]));

  const snapshot: OrderItemSnapshot[] = group.items.map((item) => {
    const d = dishMap.get(item.dish_id)!;
    return {
      dish_id: d.id,
      name: `${d.name} (${item.member_name})`,
      unit_price: d.price,
      quantity: item.quantity,
      line_total: d.price * item.quantity,
      prep_minutes: d.prepMinutes,
      veg_type: d.vegType,
      jain_friendly: d.jainFriendly,
      allergens: d.allergens,
      spice_level: d.spiceLevel,
    };
  });

  const total = snapshot.reduce((sum, i) => sum + i.line_total, 0);
  const eta = calculateCartEta(
    snapshot.map((i) => i.prep_minutes),
    rest.lat,
    rest.lng,
    hostProfile.lat,
    hostProfile.lng
  );

  // Create a synthetic used preview record to satisfy FK constraint on orders.previewId
  const previewId = generateId('gprv');
  const addressSnapshot = {
    addressText: hostProfile.addressText || `${hostProfile.city} City Centre`,
    city: hostProfile.city,
    lat: hostProfile.lat,
    lng: hostProfile.lng,
  };
  await db.insert(schema.orderPreviews).values({
    id: previewId,
    userId: requesterUserId,
    restaurantId: rest.id,
    cartHash: `group:${group.id}`,
    itemsSnapshot: snapshot,
    total,
    etaMinutes: eta.etaMinutes,
    addressSnapshot,
    budgetLimit: hostProfile.defaultBudget,
    budgetOverride: true,
    highValueAck: true,
    expiresAt: new Date(now.getTime() + 60_000),
    usedAt: now,
  });

  const orderId = generateId('ord');
  await db.insert(schema.orders).values({
    id: orderId,
    userId: requesterUserId,
    restaurantId: rest.id,
    previewId,
    status: 'PLACED',
    total,
    etaMinutes: eta.etaMinutes,
    itemsSnapshot: snapshot,
    addressSnapshot,
    lifecycleSpeed: getConfiguredLifecycleSpeed(),
    placedAt: now,
    updatedAt: now,
  });

  await db.insert(schema.orderEvents).values({
    id: generateId('evt'),
    orderId,
    status: 'PLACED',
    note: `Group order (${group.code}) placed by host.`,
    createdAt: now,
  });

  await db
    .update(schema.groupOrders)
    .set({ status: 'PLACED', placedOrderId: orderId, updatedAt: now })
    .where(eq(schema.groupOrders.id, group.id));

  return { order_id: orderId, total, eta_minutes: eta.etaMinutes, status: 'PLACED' };
}
