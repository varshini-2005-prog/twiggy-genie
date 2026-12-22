import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ThreadConstraints } from '@/db/schema';
import { isTwiggyError } from '@/lib/errors';
import {
  AddToCartInputSchema,
  CancelOrderInputSchema,
  CancelOrderOutputSchema,
  CartOutputSchema,
  GetMenuInputSchema,
  GetMenuOutputSchema,
  PlaceOrderInputSchema,
  PlaceOrderOutputSchema,
  PreviewOrderInputSchema,
  PreviewOrderOutputSchema,
  SearchRestaurantsInputSchema,
  SearchRestaurantsOutputSchema,
  TrackOrderInputSchema,
  TrackOrderOutputSchema,
} from '@/lib/schemas';
import {
  addToCart,
  cancelOrder,
  getMenu,
  placeOrder,
  previewOrder,
  searchRestaurants,
  syncAndGetOrder,
  viewCart,
} from '@/services/commerce-service';
import { z } from 'zod';

function okResult<T extends Record<string, unknown>>(data: T) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(data) }],
    structuredContent: data,
  };
}

function errorResult(err: unknown) {
  const payload = isTwiggyError(err)
    ? err.toJSON()
    : {
        error: 'TOOL_ERROR',
        message: err instanceof Error ? err.message : 'Unexpected tool error.',
        next_action: 'Review the arguments and try again.',
      };

  return {
    isError: true,
    content: [{ type: 'text' as const, text: JSON.stringify(payload) }],
  };
}

/**
 * Builds a fresh stateless MCP server scoped to the authenticated userId.
 * All restaurant description fields are strictly excluded by the service layer.
 */
export function createTwiggyMcpServer(
  userId: string,
  threadConstraints?: ThreadConstraints | null,
  threadId?: string | null
): McpServer {
  const server = new McpServer({
    name: 'twiggy-genie-mcp',
    version: '1.0.0',
  });

  server.registerTool(
    'search_restaurants',
    {
      title: 'Search Restaurants & Dishes',
      description:
        'Search open restaurants and matching dishes in a single call. Always filters out dishes that violate the authenticated user diet or allergen rules (including untagged fish allergy checks). Returns dish IDs, prices in whole rupees, and Haversine ETAs. Never invents restaurants that do not exist.',
      inputSchema: SearchRestaurantsInputSchema.shape,
      outputSchema: SearchRestaurantsOutputSchema.shape,
    },
    async (args) => {
      try {
        const result = await searchRestaurants(userId, args, threadConstraints);
        return okResult(result);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    'get_menu',
    {
      title: 'Get Restaurant Menu',
      description:
        'Get the menu for a specific restaurant_id (e.g. R001), including open status, travel ETA, dish IDs, prices, spice levels (0-5), and safety compliance. By default excludes dishes unsafe for the user.',
      inputSchema: GetMenuInputSchema.shape,
      outputSchema: GetMenuOutputSchema.shape,
    },
    async (args) => {
      try {
        const result = await getMenu(userId, args, threadConstraints);
        return okResult(result);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    'add_to_cart',
    {
      title: 'Add, Update, or Remove Cart Item',
      description:
        'Add or update an item in the cart strictly by exact dish_id (never by dish name). Set quantity to 0 to remove an item (useful for swaps). Enforces single-restaurant cart, open hours, diet, and allergen safety.',
      inputSchema: AddToCartInputSchema.shape,
      outputSchema: CartOutputSchema.shape,
    },
    async (args) => {
      try {
        const result = await addToCart(userId, args, threadConstraints);
        return okResult(result);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    'view_cart',
    {
      title: 'View Current Cart',
      description:
        'Return the authenticated user cart with itemized totals (whole rupees, no hidden fees), slowest-dish ETA, restaurant open status, and allergen/diet check.',
      inputSchema: z.object({}).shape,
      outputSchema: CartOutputSchema.shape,
    },
    async () => {
      try {
        const result = await viewCart(userId, threadConstraints);
        return okResult(result);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    'preview_order',
    {
      title: 'Preview Order & Get Confirmation ID',
      description:
        'Validate cart safety, restaurant open status, budget limit, and high-value threshold (₹2,000). Returns a single-use confirmation_id valid for 10 minutes bound to user, cart hash, total, and address. For totals above ₹2,000, the first call returns status=needs_high_value_ack with no confirmation_id; call again with acknowledged_total equal to the exact total only after the user explicitly agrees.',
      inputSchema: PreviewOrderInputSchema.shape,
      outputSchema: PreviewOrderOutputSchema.shape,
    },
    async (args) => {
      try {
        const result = await previewOrder(userId, args, threadConstraints, threadId);
        return okResult(result);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    'place_order',
    {
      title: 'Place Order',
      description:
        'Atomically place an order using the single-use confirmation_id returned by preview_order. Fails if missing, invalid, expired, already used, belongs to another user, cart/address changed, restaurant closed, or safety recheck fails. Only call AFTER showing the preview and receiving explicit user confirmation.',
      inputSchema: PlaceOrderInputSchema.shape,
      outputSchema: PlaceOrderOutputSchema.shape,
    },
    async (args) => {
      try {
        const result = await placeOrder(userId, args.confirmation_id, threadConstraints);
        return okResult(result);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    'track_order',
    {
      title: 'Track Order',
      description:
        'Get live timestamp-derived order status (PLACED, ACCEPTED, PREPARING, OUT_FOR_DELIVERY, DELIVERED, or CANCELLED) and event timeline for an order belonging to the authenticated user.',
      inputSchema: TrackOrderInputSchema.shape,
      outputSchema: TrackOrderOutputSchema.shape,
    },
    async (args) => {
      try {
        const result = await syncAndGetOrder(userId, args.order_id);
        return okResult(result);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    'cancel_order',
    {
      title: 'Cancel Order',
      description:
        'Cancel an order belonging to the authenticated user. Only allowed before OUT_FOR_DELIVERY.',
      inputSchema: CancelOrderInputSchema.shape,
      outputSchema: CancelOrderOutputSchema.shape,
    },
    async (args) => {
      try {
        const result = await cancelOrder(userId, args.order_id);
        return okResult(result);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  return server;
}
