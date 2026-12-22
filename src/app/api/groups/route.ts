import { NextResponse } from 'next/server';
import { requireRequestUser } from '@/lib/auth';
import { handleApiError } from '@/lib/http';
import { createGroupOrder } from '@/services/group-order-service';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  try {
    const user = await requireRequestUser(req);
    const body = await req.json().catch(() => ({}));
    const title = typeof body.title === 'string' ? body.title : 'Team lunch order';
    const group = await createGroupOrder(user.id, title);
    return NextResponse.json({ group }, { status: 201 });
  } catch (err) {
    return handleApiError(err);
  }
}
