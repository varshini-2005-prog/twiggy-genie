import { NextResponse } from 'next/server';
import { requireRequestUser } from '@/lib/auth';
import { handleApiError } from '@/lib/http';
import { AddToCartInputSchema } from '@/lib/schemas';
import { addToCart } from '@/services/commerce-service';
import { getThreadConstraintsIfOwned } from '@/services/thread-service';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  try {
    const user = await requireRequestUser(req);
    const body = await req.json();
    const threadId = typeof body.threadId === 'string' ? body.threadId : null;
    const constraints = await getThreadConstraintsIfOwned(user.id, threadId);
    const parsed = AddToCartInputSchema.parse(body);
    const cart = await addToCart(user.id, parsed, constraints);
    return NextResponse.json(cart);
  } catch (err) {
    return handleApiError(err);
  }
}
