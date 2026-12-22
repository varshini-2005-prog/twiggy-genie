import { NextResponse } from 'next/server';
import { requireRequestUser } from '@/lib/auth';
import { handleApiError } from '@/lib/http';
import { clearCart, viewCart } from '@/services/commerce-service';
import { getThreadConstraintsIfOwned } from '@/services/thread-service';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const user = await requireRequestUser(req);
    const { searchParams } = new URL(req.url);
    const threadId = searchParams.get('threadId');
    const constraints = await getThreadConstraintsIfOwned(user.id, threadId);
    const cart = await viewCart(user.id, constraints);
    return NextResponse.json(cart);
  } catch (err) {
    return handleApiError(err);
  }
}

export async function DELETE(req: Request) {
  try {
    const user = await requireRequestUser(req);
    await clearCart(user.id);
    const cart = await viewCart(user.id);
    return NextResponse.json(cart);
  } catch (err) {
    return handleApiError(err);
  }
}
