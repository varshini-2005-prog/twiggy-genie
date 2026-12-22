import { NextResponse } from 'next/server';
import { requireRequestUser } from '@/lib/auth';
import { handleApiError } from '@/lib/http';
import { PreviewOrderInputSchema } from '@/lib/schemas';
import { previewOrder } from '@/services/commerce-service';
import { getThreadConstraintsIfOwned } from '@/services/thread-service';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  try {
    const user = await requireRequestUser(req);
    const body = await req.json().catch(() => ({}));
    const threadId = typeof body.threadId === 'string' ? body.threadId : null;
    const constraints = await getThreadConstraintsIfOwned(user.id, threadId);
    const parsed = PreviewOrderInputSchema.parse(body);
    const preview = await previewOrder(user.id, parsed, constraints, threadId);
    return NextResponse.json(preview);
  } catch (err) {
    return handleApiError(err);
  }
}
