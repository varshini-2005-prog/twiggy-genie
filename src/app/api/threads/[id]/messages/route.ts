import { NextResponse } from 'next/server';
import { requireRequestUser } from '@/lib/auth';
import { handleApiError } from '@/lib/http';
import { getThreadForUser, getThreadMessages } from '@/services/thread-service';

export const dynamic = 'force-dynamic';

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireRequestUser(req);
    const { id } = await context.params;
    const thread = await getThreadForUser(user.id, id);
    const messages = await getThreadMessages(user.id, id);
    return NextResponse.json({ thread, messages });
  } catch (err) {
    return handleApiError(err);
  }
}
