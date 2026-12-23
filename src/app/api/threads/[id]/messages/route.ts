import { NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { getDb, schema } from '@/db';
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

    // Return the exact preview_ids (confirmation_ids) that actually resulted in a placed order
    const db = getDb();
    const placedRows = await db
      .select({ previewId: schema.orders.previewId })
      .from(schema.orders)
      .where(eq(schema.orders.userId, user.id));
    const confirmedPreviewIds = placedRows.map((r) => r.previewId);

    return NextResponse.json({ thread, messages, confirmedPreviewIds });
  } catch (err) {
    return handleApiError(err);
  }
}
