import { NextResponse } from 'next/server';
import { requireRequestUser } from '@/lib/auth';
import { handleApiError } from '@/lib/http';
import { cancelOrder } from '@/services/commerce-service';

export const dynamic = 'force-dynamic';

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireRequestUser(req);
    const { id } = await context.params;
    const result = await cancelOrder(user.id, id);
    return NextResponse.json(result);
  } catch (err) {
    return handleApiError(err);
  }
}
