import { NextResponse } from 'next/server';
import { requireRequestUser } from '@/lib/auth';
import { handleApiError } from '@/lib/http';
import { syncAndGetOrder } from '@/services/commerce-service';

export const dynamic = 'force-dynamic';

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireRequestUser(req);
    const { id } = await context.params;
    const order = await syncAndGetOrder(user.id, id);
    return NextResponse.json(order);
  } catch (err) {
    return handleApiError(err);
  }
}
