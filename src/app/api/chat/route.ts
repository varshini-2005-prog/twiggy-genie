import { z } from 'zod';
import { createApiToken, requireRequestUser } from '@/lib/auth';
import { handleApiError } from '@/lib/http';
import { viewCart } from '@/services/commerce-service';
import { getAppBaseUrl, runGenieTurn } from '@/services/genie-agent';
import { createThread, getThreadForUser } from '@/services/thread-service';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const ChatRequestSchema = z.object({
  message: z.string().min(1).max(2000),
  threadId: z.string().optional(),
});

/**
 * Streaming SSE endpoint for Genie web chat.
 * Uses the real /mcp endpoint with a bearer token scoped to the authenticated user.
 */
export async function POST(req: Request) {
  let user;
  try {
    user = await requireRequestUser(req);
  } catch (err) {
    return handleApiError(err);
  }

  let body;
  try {
    body = ChatRequestSchema.parse(await req.json());
  } catch (err) {
    return handleApiError(err);
  }

  let thread;
  try {
    thread = body.threadId
      ? await getThreadForUser(user.id, body.threadId)
      : await createThread(user.id, body.message.slice(0, 60));
  } catch (err) {
    return handleApiError(err);
  }

  // Forward bearer token if caller provided one (e.g. eval script), otherwise mint a scoped token for the logged-in user
  const authHeader = req.headers.get('authorization');
  const bearerToken =
    authHeader && authHeader.startsWith('Bearer ')
      ? authHeader.slice('Bearer '.length).trim()
      : await createApiToken(user.id, 'web-chat');

  const baseUrl = getAppBaseUrl(req);
  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    async start(controller) {
      const emit = (event: string, data: unknown) => {
        controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      };

      emit('thread', { threadId: thread.id, title: thread.title });

      try {
        const result = await runGenieTurn({
          userId: user.id,
          threadId: thread.id,
          userMessage: body.message,
          bearerToken,
          baseUrl,
          callbacks: {
            onTextDelta: (delta) => emit('text_delta', { delta }),
            onToolTrace: (trace) => emit('tool_trace', trace),
            onCartUpdate: (cart) => emit('cart_update', cart),
            onPreviewShown: (preview) => emit('preview_shown', preview),
            onOrderPlaced: (order) => emit('order_placed', order),
          },
        });

        const finalCart = await viewCart(user.id, {
          diet: thread.constraints?.diet,
          allergens: thread.constraints?.allergens,
        }).catch(() => null);
        if (finalCart) emit('cart_update', finalCart);

        emit('done', {
          threadId: thread.id,
          latencyMs: result.latencyMs,
          usage: result.usage,
          provider: result.provider,
          modelName: result.modelName,
          error: result.error ?? null,
        });
      } catch (err) {
        emit('error', {
          message: err instanceof Error ? err.message : 'Chat stream error',
        });
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    },
  });
}
