import { NextResponse } from 'next/server';
import { requireRequestUser } from '@/lib/auth';
import { handleApiError } from '@/lib/http';
import { placeGroupOrder } from '@/services/group-order-service';

export const dynamic = 'force-dynamic';

export async function POST(
  req: Request,
  context: { params: Promise<{ code: string }> }
) {
  try {
    const user = await requireRequestUser(req);
    const { code } = await context.params;
    const result = await placeGroupOrder(code, user.id);
    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    return handleApiError(err);
  }
}
