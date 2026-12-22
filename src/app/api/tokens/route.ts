import { NextResponse } from 'next/server';
import { desc, eq } from 'drizzle-orm';
import { getDb, schema } from '@/db';
import { createApiToken, requireRequestUser } from '@/lib/auth';
import { handleApiError } from '@/lib/http';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const user = await requireRequestUser(req);
    const db = getDb();
    const tokens = await db
      .select({
        id: schema.apiTokens.id,
        label: schema.apiTokens.label,
        createdAt: schema.apiTokens.createdAt,
        lastUsedAt: schema.apiTokens.lastUsedAt,
        revokedAt: schema.apiTokens.revokedAt,
      })
      .from(schema.apiTokens)
      .where(eq(schema.apiTokens.userId, user.id))
      .orderBy(desc(schema.apiTokens.createdAt));

    return NextResponse.json({ tokens });
  } catch (err) {
    return handleApiError(err);
  }
}

export async function POST(req: Request) {
  try {
    const user = await requireRequestUser(req);
    const body = await req.json().catch(() => ({}));
    const label = typeof body.label === 'string' && body.label.trim() ? body.label.trim().slice(0, 40) : 'mcp-client';
    const token = await createApiToken(user.id, label);
    return NextResponse.json({ token, label }, { status: 201 });
  } catch (err) {
    return handleApiError(err);
  }
}
