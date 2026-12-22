import { requireRequestUser } from '@/lib/auth';
import { handleApiError } from '@/lib/http';
import { syncAndGetOrder } from '@/services/commerce-service';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * SSE stream pushing order status updates derived from timestamps.
 * Client reconnects automatically using EventSource retry if the serverless function ends.
 */
export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  let user;
  try {
    user = await requireRequestUser(req);
  } catch (err) {
    return handleApiError(err);
  }

  const { id: orderId } = await context.params;

  // Verify ownership before starting SSE stream
  try {
    await syncAndGetOrder(user.id, orderId);
  } catch (err) {
    return handleApiError(err);
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const sendEvent = (event: string, data: unknown) => {
        controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      };

      // Instruct EventSource to reconnect in 2.5s if function exits before terminal status
      controller.enqueue(encoder.encode('retry: 2500\n\n'));

      let lastStatus = '';
      let lastEventsCount = -1;
      const startedAt = Date.now();
      const maxWindowMs = 45_000; // close cleanly before serverless timeout so client reconnects

      while (!req.signal.aborted && Date.now() - startedAt < maxWindowMs) {
        try {
          const order = await syncAndGetOrder(user.id, orderId);
          if (order.status !== lastStatus || order.events.length !== lastEventsCount) {
            lastStatus = order.status;
            lastEventsCount = order.events.length;
            sendEvent('order_update', order);
          } else {
            controller.enqueue(encoder.encode(': heartbeat\n\n'));
          }

          if (order.status === 'DELIVERED' || order.status === 'CANCELLED') {
            sendEvent('done', { order_id: order.order_id, status: order.status });
            controller.close();
            return;
          }
        } catch (err) {
          sendEvent('error', {
            message: err instanceof Error ? err.message : 'Failed to refresh order status',
          });
          controller.close();
          return;
        }

        await new Promise((resolve) => setTimeout(resolve, 2500));
      }

      if (!req.signal.aborted) {
        sendEvent('reconnect', { order_id: orderId });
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
