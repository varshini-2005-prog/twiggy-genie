import { NextResponse } from 'next/server';
import { requireRequestUser } from '@/lib/auth';
import { handleApiError } from '@/lib/http';
import { PlaceOrderInputSchema } from '@/lib/schemas';
import { listUserOrders, placeOrder } from '@/services/commerce-service';
import { getThreadConstraintsIfOwned } from '@/services/thread-service';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const user = await requireRequestUser(req);
    const orders = await listUserOrders(user.id);
    return NextResponse.json({ orders });
  } catch (err) {
    return handleApiError(err);
  }
}

export async function POST(req: Request) {
  try {
    const user = await requireRequestUser(req);
    const body = await req.json();
    const threadId = typeof body.threadId === 'string' ? body.threadId : null;
    const constraints = await getThreadConstraintsIfOwned(user.id, threadId);
    const parsed = PlaceOrderInputSchema.parse(body);
    const order = await placeOrder(user.id, parsed.confirmation_id, constraints);
    return NextResponse.json(order, { status: 201 });
  } catch (err) {
    return handleApiError(err);
  }
}
