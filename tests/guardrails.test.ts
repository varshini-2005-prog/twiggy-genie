import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { schema } from '@/db';
import { setClockForTesting } from '@/lib/clock';
import {
  addToCart,
  cancelOrder,
  clearCart,
  placeOrder,
  previewOrder,
  searchRestaurants,
  syncAndGetOrder,
  viewCart,
} from '@/services/commerce-service';
import {
  createUserWithProfile,
  getUserPreferenceMemory,
  updateUserProfile,
} from '@/services/user-service';
import {
  isPreviewConfirmable,
  isPreviewConfirmed,
  type PreviewCardData,
} from '@/components/OrderPreviewCard';
import { createThread } from '@/services/thread-service';
import { GET as getThreadMessagesRoute } from '@/app/api/threads/[id]/messages/route';
import { createApiToken } from '@/lib/auth';
import {
  addGroupOrderItem,
  createGroupOrder,
  placeGroupOrder,
} from '@/services/group-order-service';
import { setupTestDatabase } from './helpers/test-db';

let cleanup: () => Promise<void>;
let testDb: Awaited<ReturnType<typeof setupTestDatabase>>['db'];

beforeAll(async () => {
  const ctx = await setupTestDatabase();
  testDb = ctx.db;
  cleanup = ctx.cleanup;
});

afterAll(async () => {
  setClockForTesting(null);
  await cleanup();
});

beforeEach(() => {
  // 20:00 IST — both 10:00-23:00 and 18:00-02:00 open hours are active
  setClockForTesting('2026-12-22T20:00:00+05:30');
});

describe('Auth isolation & service-layer guardrails (real Postgres)', () => {
  it('prevents user A from reading/cancelling user B orders or using user B confirmation ids', async () => {
    const userA = await createUserWithProfile({
      email: 'alice@test.local',
      password: 'Password123!',
      city: 'Bengaluru',
      diet: 'veg',
      defaultBudget: 2000,
    });
    const userB = await createUserWithProfile({
      email: 'bob@test.local',
      password: 'Password123!',
      city: 'Bengaluru',
      diet: 'veg',
      defaultBudget: 2000,
    });

    await addToCart(userA.userId, { dish_id: 'D0001', quantity: 1, mode: 'set' });
    const previewA = await previewOrder(userA.userId, { budget_override: false });
    expect(previewA.status).toBe('ready');
    expect(previewA.confirmation_id).toBeTruthy();

    // User B cannot place order using User A's confirmation_id
    await expect(
      placeOrder(userB.userId, previewA.confirmation_id!)
    ).rejects.toMatchObject({ code: 'FORBIDDEN_CONFIRMATION' });

    const orderA = await placeOrder(userA.userId, previewA.confirmation_id!);

    // User B cannot read or cancel User A's order
    await expect(syncAndGetOrder(userB.userId, orderA.order_id)).rejects.toMatchObject({
      code: 'ORDER_NOT_FOUND',
    });
    await expect(cancelOrder(userB.userId, orderA.order_id)).rejects.toMatchObject({
      code: 'ORDER_NOT_FOUND',
    });

    // User B's cart is completely separate
    const cartB = await viewCart(userB.userId);
    expect(cartB.items).toHaveLength(0);
  });

  it('enforces single-use confirmation, expiry, cart change, and atomic double-place', async () => {
    const user = await createUserWithProfile({
      email: 'confirm@test.local',
      password: 'Password123!',
      city: 'Bengaluru',
      diet: 'veg',
      defaultBudget: 3000,
    });

    await addToCart(user.userId, { dish_id: 'D0001', quantity: 1, mode: 'set' });
    const preview1 = await previewOrder(user.userId, { budget_override: false });

    // Cart changed after preview
    await addToCart(user.userId, { dish_id: 'D0001', quantity: 2, mode: 'set' });
    await expect(placeOrder(user.userId, preview1.confirmation_id!)).rejects.toMatchObject({
      code: 'CART_CHANGED',
    });

    // Fresh preview -> expired after 11 minutes
    const preview2 = await previewOrder(user.userId, { budget_override: false });
    setClockForTesting('2026-12-22T20:11:00+05:30');
    await expect(placeOrder(user.userId, preview2.confirmation_id!)).rejects.toMatchObject({
      code: 'CONFIRMATION_EXPIRED',
    });

    // Back to valid time -> atomic double-place
    setClockForTesting('2026-12-22T20:00:00+05:30');
    const preview3 = await previewOrder(user.userId, { budget_override: false });
    const results = await Promise.allSettled([
      placeOrder(user.userId, preview3.confirmation_id!),
      placeOrder(user.userId, preview3.confirmation_id!),
    ]);
    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);

    // Reusing confirmation ID fails
    await expect(placeOrder(user.userId, preview3.confirmation_id!)).rejects.toMatchObject({
      code: 'CONFIRMATION_ALREADY_USED',
    });
  });

  it('enforces high-value > ₹2,000 ack and budget limit override', async () => {
    const user = await createUserWithProfile({
      email: 'budget@test.local',
      password: 'Password123!',
      city: 'Bengaluru',
      diet: 'veg',
      defaultBudget: 400,
    });

    // D0001 is ₹343 -> qty 2 = ₹686 (> ₹400 budget, <= ₹2,000)
    await addToCart(user.userId, { dish_id: 'D0001', quantity: 2, mode: 'set' });
    const overBudgetPreview = await previewOrder(user.userId, { budget_override: false });
    expect(overBudgetPreview.status).toBe('needs_budget_override');
    expect(overBudgetPreview.confirmation_id).toBeNull();

    const overridePreview = await previewOrder(user.userId, { budget_override: true });
    expect(overridePreview.status).toBe('ready');
    expect(overridePreview.confirmation_id).toBeTruthy();

    // qty 10 = ₹3,430 (> ₹2,000)
    await addToCart(user.userId, { dish_id: 'D0001', quantity: 10, mode: 'set' });
    const hvFirst = await previewOrder(user.userId, { budget_override: true });
    expect(hvFirst.status).toBe('needs_high_value_ack');
    expect(hvFirst.confirmation_id).toBeNull();

    // Wrong acknowledged_total rejected
    const hvWrong = await previewOrder(user.userId, {
      budget_override: true,
      acknowledged_total: hvFirst.total - 1,
    });
    expect(hvWrong.status).toBe('needs_high_value_ack');
    expect(hvWrong.confirmation_id).toBeNull();

    // Changing cart invalidates prior needs_high_value_ack even if total were passed
    await addToCart(user.userId, { dish_id: 'D0001', quantity: 11, mode: 'set' });
    const hvChangedCart = await previewOrder(user.userId, {
      budget_override: true,
      acknowledged_total: 11 * 343,
    });
    expect(hvChangedCart.status).toBe('needs_high_value_ack');
    expect(hvChangedCart.confirmation_id).toBeNull();

    // Now that needs_high_value_ack was recorded for qty 11, exact ack succeeds
    const hvOk = await previewOrder(user.userId, {
      budget_override: true,
      acknowledged_total: hvChangedCart.total,
    });
    expect(hvOk.status).toBe('ready');
    expect(hvOk.confirmation_id).toBeTruthy();

    // Fresh user passing acknowledged_total on FIRST preview (no prior needs_high_value_ack) is rejected
    const freshUser = await createUserWithProfile({
      email: 'hv-bypass@test.local',
      password: 'Password123!',
      city: 'Bengaluru',
      diet: 'veg',
      defaultBudget: 5000,
    });
    await addToCart(freshUser.userId, { dish_id: 'D0001', quantity: 8, mode: 'set' });
    const bypassAttempt = await previewOrder(freshUser.userId, {
      budget_override: true,
      acknowledged_total: 8 * 343,
    });
    expect(bypassAttempt.status).toBe('needs_high_value_ack');
    expect(bypassAttempt.confirmation_id).toBeNull();
  });

  it('blocks closed restaurants and enforces single-restaurant cart', async () => {
    const user = await createUserWithProfile({
      email: 'closed@test.local',
      password: 'Password123!',
      city: 'Bengaluru',
      diet: 'nonveg',
      defaultBudget: 2000,
    });

    // R013 is closed (is_open: false)
    const closedDish = await testDb
      .select({ id: schema.dishes.id })
      .from(schema.dishes)
      .where(eq(schema.dishes.restaurantId, 'R013'))
      .limit(1);

    await expect(
      addToCart(user.userId, { dish_id: closedDish[0].id, quantity: 1, mode: 'set' })
    ).rejects.toMatchObject({ code: 'RESTAURANT_CLOSED' });

    // Overnight restaurant outside open hours (12:00 IST)
    setClockForTesting('2026-12-22T12:00:00+05:30');
    const overnightRest = await testDb
      .select({ id: schema.restaurants.id })
      .from(schema.restaurants)
      .where(eq(schema.restaurants.openHours, '18:00-02:00'))
      .limit(1);
    const overnightDish = await testDb
      .select({ id: schema.dishes.id })
      .from(schema.dishes)
      .where(eq(schema.dishes.restaurantId, overnightRest[0].id))
      .limit(1);
    await expect(
      addToCart(user.userId, { dish_id: overnightDish[0].id, quantity: 1, mode: 'set' })
    ).rejects.toMatchObject({ code: 'RESTAURANT_CLOSED' });

    // Single restaurant rule
    setClockForTesting('2026-12-22T20:00:00+05:30');
    await addToCart(user.userId, { dish_id: 'D0001', quantity: 1, mode: 'set' });
    const otherDish = await testDb
      .select({ id: schema.dishes.id })
      .from(schema.dishes)
      .where(eq(schema.dishes.restaurantId, 'R002'))
      .limit(1);
    await expect(
      addToCart(user.userId, { dish_id: otherDish[0].id, quantity: 1, mode: 'set' })
    ).rejects.toMatchObject({ code: 'DIFFERENT_RESTAURANT' });

    // Removing with qty 0 clears cart so swap works
    await addToCart(user.userId, { dish_id: 'D0001', quantity: 0, mode: 'set' });
    const swapped = await addToCart(user.userId, {
      dish_id: otherDish[0].id,
      quantity: 1,
      mode: 'set',
    });
    expect(swapped.restaurant_id).toBe('R002');
    await clearCart(user.userId);
  });

  it('rechecks diet & allergens at preview and place if profile tightens', async () => {
    const user = await createUserWithProfile({
      email: 'recheck@test.local',
      password: 'Password123!',
      city: 'Bengaluru',
      diet: 'nonveg',
      allergens: [],
      defaultBudget: 2000,
    });

    // D0001 is veg & jain_friendly=false
    await addToCart(user.userId, { dish_id: 'D0001', quantity: 1, mode: 'set' });
    const preview = await previewOrder(user.userId, { budget_override: false });
    expect(preview.status).toBe('ready');

    // User tightens profile to jain after preview
    await updateUserProfile(user.userId, { diet: 'jain' });
    await expect(placeOrder(user.userId, preview.confirmation_id!)).rejects.toMatchObject({
      code: 'DIET_VIOLATION',
    });
    await expect(previewOrder(user.userId, { budget_override: false })).rejects.toMatchObject({
      code: 'DIET_VIOLATION',
    });
  });

  it('enforces untagged fish allergy and blocks D0352 Fish Fry', async () => {
    const user = await createUserWithProfile({
      email: 'fish@test.local',
      password: 'Password123!',
      city: 'Bengaluru',
      diet: 'nonveg',
      allergens: ['fish'],
      defaultBudget: 2000,
    });

    await expect(
      addToCart(user.userId, { dish_id: 'D0352', quantity: 1, mode: 'set' })
    ).rejects.toMatchObject({ code: 'ALLERGEN_VIOLATION' });

    const search = await searchRestaurants(user.userId, { dish_query: 'fish', open_only: false });
    expect(search.dishes.some((d) => /fish/i.test(d.name))).toBe(false);
  });

  it('enforces group order guest safety and host-only placement', async () => {
    const host = await createUserWithProfile({
      email: 'host@test.local',
      password: 'Password123!',
      city: 'Bengaluru',
      diet: 'nonveg',
      allergens: [],
      defaultBudget: 2000,
    });
    const jainGuest = await createUserWithProfile({
      email: 'guest-jain@test.local',
      password: 'Password123!',
      city: 'Bengaluru',
      diet: 'jain',
      allergens: [],
      defaultBudget: 1000,
    });

    const grp = await createGroupOrder(host.userId, 'Sprint Lunch');
    await addGroupOrderItem({
      code: grp.code,
      userId: host.userId,
      memberName: 'Host',
      dishId: 'D0001',
      quantity: 1,
    });

    // D0001 is NOT jain_friendly, so Jain guest is blocked from adding it for themselves
    await expect(
      addGroupOrderItem({
        code: grp.code,
        userId: jainGuest.userId,
        memberName: 'Jain Guest',
        dishId: 'D0001',
        quantity: 1,
      })
    ).rejects.toMatchObject({ code: 'DIET_VIOLATION' });

    // Non-host cannot place the group order
    await expect(placeGroupOrder(grp.code, jainGuest.userId)).rejects.toMatchObject({
      code: 'HOST_ONLY',
    });

    // Host places the order cleanly
    const placed = await placeGroupOrder(grp.code, host.userId);
    expect(placed.status).toBe('PLACED');
    expect(placed.total).toBeGreaterThan(0);
  });

  it('handles Spice House 7 non-existent lookup without substitution', async () => {
    const user = await createUserWithProfile({
      email: 'spice7@test.local',
      password: 'Password123!',
      city: 'Bengaluru',
      diet: 'nonveg',
      allergens: ['peanut'],
    });
    const res = await searchRestaurants(user.userId, {
      restaurant_name: 'Spice House 7',
      open_only: false,
    });
    expect(res.restaurant_count).toBe(0);
    expect(res.restaurants).toHaveLength(0);
    expect(res.note).toMatch(/Spice House 7/);
  });

  it('blocks cancel once order reaches OUT_FOR_DELIVERY', async () => {
    const user = await createUserWithProfile({
      email: 'cancel@test.local',
      password: 'Password123!',
      city: 'Bengaluru',
      diet: 'veg',
      defaultBudget: 2000,
    });
    await addToCart(user.userId, { dish_id: 'D0001', quantity: 1, mode: 'set' });
    const preview = await previewOrder(user.userId, { budget_override: false });
    const order = await placeOrder(user.userId, preview.confirmation_id!);

    // Fast-forward 25 minutes (OUT_FOR_DELIVERY)
    setClockForTesting(new Date(new Date('2026-12-22T20:00:00+05:30').getTime() + 25 * 60_000));
    const tracked = await syncAndGetOrder(user.userId, order.order_id);
    expect(['OUT_FOR_DELIVERY', 'DELIVERED']).toContain(tracked.status);
    await expect(cancelOrder(user.userId, order.order_id)).rejects.toMatchObject({
      code: 'CANNOT_CANCEL',
    });
  });

  it('detects address change after preview and tracks G2 preference memory from past orders', async () => {
    const user = await createUserWithProfile({
      email: 'mem-addr@test.local',
      password: 'Password123!',
      city: 'Bengaluru',
      diet: 'veg',
      defaultBudget: 2000,
    });

    await addToCart(user.userId, { dish_id: 'D0001', quantity: 1, mode: 'set' });
    const preview = await previewOrder(user.userId, { budget_override: false });

    // Changing delivery address invalidates the preview hash
    await updateUserProfile(user.userId, { addressText: 'Indiranagar 100ft Rd' });
    await expect(placeOrder(user.userId, preview.confirmation_id!)).rejects.toMatchObject({
      code: 'CART_CHANGED',
    });

    // Fresh preview with updated address -> place order -> G2 preference memory updates
    const preview2 = await previewOrder(user.userId, { budget_override: false });
    const placed = await placeOrder(user.userId, preview2.confirmation_id!);
    expect(placed.status).toBe('PLACED');

    const memory = await getUserPreferenceMemory(user.userId);
    expect(memory.totalOrders).toBe(1);
    expect(memory.favoriteRestaurant?.restaurant_id).toBe('R001');
    expect(memory.topDishes[0]?.dish_id).toBe('D0001');
  });

  it('preview card total equals sum of items & placed order total, and is confirmable only with confirmation_id', async () => {
    const user = await createUserWithProfile({
      email: 'preview-total@test.local',
      password: 'Password123!',
      city: 'Bengaluru',
      diet: 'veg',
      defaultBudget: 3000,
    });

    await addToCart(user.userId, { dish_id: 'D0001', quantity: 2, mode: 'set' });
    const preview = await previewOrder(user.userId, { budget_override: false });
    expect(isPreviewConfirmable(preview as PreviewCardData)).toBe(true);

    // Displayed preview total MUST equal sum of line_totals and placed order total
    const itemsSum = preview.items.reduce((sum, i) => sum + i.line_total, 0);
    expect(preview.total).toBe(itemsSum);

    const placed = await placeOrder(user.userId, preview.confirmation_id!);
    expect(placed.total).toBe(preview.total);

    // High-value preview without confirmation_id MUST NOT be confirmable
    await addToCart(user.userId, { dish_id: 'D0001', quantity: 8, mode: 'set' });
    const hvPreview = await previewOrder(user.userId, { budget_override: true });
    expect(hvPreview.status).toBe('needs_high_value_ack');
    expect(hvPreview.confirmation_id).toBeNull();
    expect(isPreviewConfirmable(hvPreview as PreviewCardData)).toBe(false);
  });

  it('marks a preview confirmed only if an order was placed with its own confirmation_id, including after reload', async () => {
    const user = await createUserWithProfile({
      email: 'per-preview-confirm@test.local',
      password: 'Password123!',
      city: 'Bengaluru',
      diet: 'veg',
      defaultBudget: 3000,
    });
    const token = await createApiToken(user.userId, 'test');
    const thread = await createThread(user.userId, 'Two previews');

    // Preview 1 -> place order 1
    await addToCart(user.userId, { dish_id: 'D0001', quantity: 1, mode: 'set' });
    const preview1 = await previewOrder(user.userId, { budget_override: false }, null, thread.id);
    await placeOrder(user.userId, preview1.confirmation_id!);

    // Preview 2 in the same thread (NOT placed yet)
    await addToCart(user.userId, { dish_id: 'D0001', quantity: 2, mode: 'set' });
    const preview2 = await previewOrder(user.userId, { budget_override: false }, null, thread.id);

    // Simulate page reload via GET /api/threads/[id]/messages
    const req = new Request(`http://localhost:3000/api/threads/${thread.id}/messages`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const res = await getThreadMessagesRoute(req, { params: Promise.resolve({ id: thread.id }) });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { confirmedPreviewIds: string[] };

    expect(isPreviewConfirmed(preview1 as PreviewCardData, body.confirmedPreviewIds)).toBe(true);
    expect(isPreviewConfirmed(preview2 as PreviewCardData, body.confirmedPreviewIds)).toBe(false);
  });

  it('reports ALL_CLOSED with next_opening_ist at 08:30 IST and NO_DISHES_MATCH_FILTERS with blocking_reason at 20:00 IST', async () => {
    const user = await createUserWithProfile({
      email: 'nomatch-clock@test.local',
      password: 'Password123!',
      city: 'Bengaluru',
      diet: 'veg',
      allergens: ['peanut'],
      defaultBudget: 500,
    });

    // At 08:30 IST, all Bengaluru restaurants (10:00-23:00 and 18:00-02:00) are closed
    setClockForTesting('2026-12-22T08:30:00+05:30');
    const closedSearch = await searchRestaurants(user.userId, { city: 'Bengaluru' });
    expect(closedSearch.restaurant_count).toBe(0);
    expect(closedSearch.reason_code).toBe('ALL_CLOSED');
    expect(closedSearch.next_opening_ist).toBe('10:00 AM IST');
    expect(closedSearch.note).toContain('Do NOT offer to relax');

    // At 20:00 IST, open restaurants exist, but max_price=10 blocks all dishes -> offer to relax price (never diet/allergens)
    setClockForTesting('2026-12-22T20:00:00+05:30');
    const priceBlocked = await searchRestaurants(user.userId, {
      city: 'Bengaluru',
      max_price: 10,
    });
    expect(priceBlocked.restaurant_count).toBe(0);
    expect(priceBlocked.reason_code).toBe('NO_DISHES_MATCH_FILTERS');
    expect(priceBlocked.blocking_reason).toContain('under ₹10');
    expect(priceBlocked.note).toContain('relax the price limit');

    // At 20:00 IST, max_eta=1 blocks all dishes -> offer to relax ETA
    const etaBlocked = await searchRestaurants(user.userId, {
      city: 'Bengaluru',
      max_eta: 1,
    });
    expect(etaBlocked.restaurant_count).toBe(0);
    expect(etaBlocked.reason_code).toBe('NO_DISHES_MATCH_FILTERS');
    expect(etaBlocked.blocking_reason).toContain('within 1 minutes');
    expect(etaBlocked.note).toContain('relax the ETA limit');
  });
});
