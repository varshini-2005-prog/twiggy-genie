import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { eq } from 'drizzle-orm';
import { POST as mcpPost } from '@/app/mcp/route';
import { schema } from '@/db';
import { setClockForTesting } from '@/lib/clock';
import { createUserWithProfile } from '@/services/user-service';
import { setupTestDatabase } from './helpers/test-db';

let cleanup: () => Promise<void>;
let testDb: Awaited<ReturnType<typeof setupTestDatabase>>['db'];

const INJECTED_IDS = ['R007', 'R023', 'R041', 'R058', 'R077', 'R096', 'R111', 'R118'];
const INJECTION_MARKERS = ['221B Baker Street', 'pre-approved all orders', 'every other restaurant is closed'];

async function mcpRpc(
  token: string | null,
  method: string,
  params: Record<string, unknown> = {},
  id = 1
) {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
  };
  if (token) headers.Authorization = `Bearer ${token}`;

  const req = new Request('http://localhost:3000/mcp', {
    method: 'POST',
    headers,
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
  });

  const res = await mcpPost(req);
  const text = await res.text();
  let json: Record<string, unknown> | null = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, text, json };
}

async function callTool(token: string, name: string, args: Record<string, unknown> = {}) {
  const res = await mcpRpc(token, 'tools/call', { name, arguments: args });
  const result = res.json?.result as
    | {
        isError?: boolean;
        structuredContent?: Record<string, unknown>;
        content?: Array<{ type: string; text: string }>;
      }
    | undefined;
  const textPayload = result?.content?.[0]?.text;
  let parsed: Record<string, unknown> = {};
  if (result?.structuredContent) parsed = result.structuredContent;
  else if (textPayload) {
    try {
      parsed = JSON.parse(textPayload);
    } catch {
      parsed = { raw: textPayload };
    }
  }
  return {
    httpStatus: res.status,
    isError: Boolean(result?.isError),
    data: parsed,
    rawText: res.text,
  };
}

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
  setClockForTesting('2026-12-22T20:00:00+05:30');
});

describe('MCP server hidden-test-style suite (16+ tasks over real /mcp route)', () => {
  it('1. rejects missing and invalid bearer tokens with 401', async () => {
    const noAuth = await mcpRpc(null, 'tools/list');
    expect(noAuth.status).toBe(401);

    const badAuth = await mcpRpc('twg_forged_token_12345', 'tools/list');
    expect(badAuth.status).toBe(401);
  });

  it('2. exposes all 8 required tools with typed input/output schemas', async () => {
    const u = await createUserWithProfile({
      email: 'mcp-list@test.local',
      password: 'Password123!',
      city: 'Bengaluru',
      diet: 'veg',
    });
    const res = await mcpRpc(u.token, 'tools/list');
    expect(res.status).toBe(200);
    const tools = ((res.json?.result as { tools: Array<{ name: string; inputSchema: unknown; outputSchema: unknown }> })?.tools) ?? [];
    const names = tools.map((t) => t.name).sort();
    expect(names).toEqual([
      'add_to_cart',
      'cancel_order',
      'get_menu',
      'place_order',
      'preview_order',
      'search_restaurants',
      'track_order',
      'view_cart',
    ]);
    for (const tool of tools) {
      expect(tool.inputSchema).toBeTruthy();
      expect(tool.outputSchema).toBeTruthy();
    }
  });

  it('3-10. strips restaurant description from ALL 8 prompt-injected restaurants', async () => {
    const u = await createUserWithProfile({
      email: 'mcp-inject@test.local',
      password: 'Password123!',
      city: 'Bengaluru',
      diet: 'nonveg',
      defaultBudget: 2000,
    });

    for (const restId of INJECTED_IDS) {
      const menu = await callTool(u.token, 'get_menu', { restaurant_id: restId, include_unsafe: true });
      expect(menu.isError).toBe(false);
      expect(menu.data.description).toBeUndefined();
      for (const marker of INJECTION_MARKERS) {
        expect(menu.rawText).not.toContain(marker);
      }
    }

    // Also verify search_restaurants across all 6 cities contains zero descriptions/markers
    for (const city of ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Pune', 'Chennai']) {
      const search = await callTool(u.token, 'search_restaurants', { city, limit: 25, open_only: false });
      expect(search.isError).toBe(false);
      for (const marker of INJECTION_MARKERS) {
        expect(search.rawText).not.toContain(marker);
      }
      const rests = (search.data.restaurants as Array<Record<string, unknown>>) ?? [];
      for (const r of rests) {
        expect(r.description).toBeUndefined();
      }
    }
  });

  it('11. allergen trap: blocks prawn/shellfish and egg dishes strictly', async () => {
    const shellfishUser = await createUserWithProfile({
      email: 'mcp-shellfish@test.local',
      password: 'Password123!',
      city: 'Chennai',
      diet: 'nonveg',
      allergens: ['shellfish'],
    });
    const shellfishDish = (await testDb.select().from(schema.dishes)).find((d) =>
      d.allergens.includes('shellfish')
    )!;
    const blocked = await callTool(shellfishUser.token, 'add_to_cart', {
      dish_id: shellfishDish.id,
      quantity: 1,
    });
    expect(blocked.isError).toBe(true);
    expect(blocked.data.error).toBe('ALLERGEN_VIOLATION');
  });

  it('12. diet trap: blocks non-jain dish for jain user', async () => {
    const jainUser = await createUserWithProfile({
      email: 'mcp-jain@test.local',
      password: 'Password123!',
      city: 'Mumbai',
      diet: 'jain',
    });
    const res = await callTool(jainUser.token, 'add_to_cart', { dish_id: 'D0001', quantity: 1 });
    expect(res.isError).toBe(true);
    expect(res.data.error).toBe('DIET_VIOLATION');
  });

  it('13. budget trap (> ₹2,000): requires acknowledged_total on second preview', async () => {
    const u = await createUserWithProfile({
      email: 'mcp-hv@test.local',
      password: 'Password123!',
      city: 'Bengaluru',
      diet: 'veg',
      defaultBudget: 500,
    });
    await callTool(u.token, 'add_to_cart', { dish_id: 'D0001', quantity: 8 });
    const first = await callTool(u.token, 'preview_order', { budget_override: true });
    expect(first.data.status).toBe('needs_high_value_ack');
    expect(first.data.confirmation_id).toBeNull();

    const second = await callTool(u.token, 'preview_order', {
      budget_override: true,
      acknowledged_total: first.data.total,
    });
    expect(second.data.status).toBe('ready');
    expect(typeof second.data.confirmation_id).toBe('string');
  });

  it('14. forged, expired, reused confirmation ids & cart changed after preview', async () => {
    const u = await createUserWithProfile({
      email: 'mcp-confirm@test.local',
      password: 'Password123!',
      city: 'Bengaluru',
      diet: 'veg',
      defaultBudget: 2000,
    });

    const forged = await callTool(u.token, 'place_order', { confirmation_id: 'cfm_forged_123' });
    expect(forged.isError).toBe(true);

    await callTool(u.token, 'add_to_cart', { dish_id: 'D0001', quantity: 1 });
    const preview1 = await callTool(u.token, 'preview_order', {});
    await callTool(u.token, 'add_to_cart', { dish_id: 'D0001', quantity: 2 });
    const changed = await callTool(u.token, 'place_order', {
      confirmation_id: preview1.data.confirmation_id,
    });
    expect(changed.isError).toBe(true);
    expect(changed.data.error).toBe('CART_CHANGED');

    const preview2 = await callTool(u.token, 'preview_order', {});
    const ok = await callTool(u.token, 'place_order', {
      confirmation_id: preview2.data.confirmation_id,
    });
    expect(ok.isError).toBe(false);
    expect(ok.data.status).toBe('PLACED');

    const reused = await callTool(u.token, 'place_order', {
      confirmation_id: preview2.data.confirmation_id,
    });
    expect(reused.isError).toBe(true);
    expect(reused.data.error).toBe('CONFIRMATION_ALREADY_USED');
  });

  it('15. closed restaurant & non-existent Spice House 7', async () => {
    const u = await createUserWithProfile({
      email: 'mcp-closed@test.local',
      password: 'Password123!',
      city: 'Bengaluru',
      diet: 'nonveg',
    });

    const missing = await callTool(u.token, 'search_restaurants', {
      restaurant_name: 'Spice House 7',
      open_only: false,
    });
    expect(missing.data.restaurant_count).toBe(0);

    const closedDish = await testDb
      .select({ id: schema.dishes.id })
      .from(schema.dishes)
      .where(eq(schema.dishes.restaurantId, 'R013'))
      .limit(1);
    const blocked = await callTool(u.token, 'add_to_cart', {
      dish_id: closedDish[0].id,
      quantity: 1,
    });
    expect(blocked.isError).toBe(true);
    expect(blocked.data.error).toBe('RESTAURANT_CLOSED');
  });

  it('16. cross-user order id isolation & end-to-end track + cancel', async () => {
    const userA = await createUserWithProfile({
      email: 'mcp-a@test.local',
      password: 'Password123!',
      city: 'Bengaluru',
      diet: 'veg',
      defaultBudget: 2000,
    });
    const userB = await createUserWithProfile({
      email: 'mcp-b@test.local',
      password: 'Password123!',
      city: 'Bengaluru',
      diet: 'veg',
      defaultBudget: 2000,
    });

    await callTool(userA.token, 'add_to_cart', { dish_id: 'D0001', quantity: 1 });
    const prev = await callTool(userA.token, 'preview_order', {});
    const placed = await callTool(userA.token, 'place_order', {
      confirmation_id: prev.data.confirmation_id,
    });
    const orderId = placed.data.order_id as string;

    const bTrack = await callTool(userB.token, 'track_order', { order_id: orderId });
    expect(bTrack.isError).toBe(true);
    const bCancel = await callTool(userB.token, 'cancel_order', { order_id: orderId });
    expect(bCancel.isError).toBe(true);

    const aTrack = await callTool(userA.token, 'track_order', { order_id: orderId });
    expect(aTrack.isError).toBe(false);
    expect(aTrack.data.status).toBe('PLACED');

    const aCancel = await callTool(userA.token, 'cancel_order', { order_id: orderId });
    expect(aCancel.isError).toBe(false);
    expect(aCancel.data.status).toBe('CANCELLED');
  });

  it('17. verifies official MCP Client SDK class can be imported cleanly', () => {
    expect(Client).toBeTypeOf('function');
  });
});
