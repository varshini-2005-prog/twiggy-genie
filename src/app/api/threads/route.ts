import { NextResponse } from 'next/server';
import { requireRequestUser } from '@/lib/auth';
import { handleApiError } from '@/lib/http';
import { createThread, listThreads } from '@/services/thread-service';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const user = await requireRequestUser(req);
    const threads = await listThreads(user.id);
    return NextResponse.json({ threads });
  } catch (err) {
    return handleApiError(err);
  }
}

export async function POST(req: Request) {
  try {
    const user = await requireRequestUser(req);
    const body = await req.json().catch(() => ({}));
    const title = typeof body.title === 'string' && body.title.trim() ? body.title.trim() : 'New order chat';
    const thread = await createThread(user.id, title);
    return NextResponse.json({ thread }, { status: 201 });
  } catch (err) {
    return handleApiError(err);
  }
}
