import { NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { getDb, schema } from '@/db';
import {
  SESSION_COOKIE_NAME,
  sessionCookieOptions,
  signSessionToken,
  verifyPassword,
} from '@/lib/auth';
import { TwiggyError } from '@/lib/errors';
import { handleApiError } from '@/lib/http';
import { LoginSchema } from '@/lib/schemas';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  try {
    const body = await req.json();
    const parsed = LoginSchema.parse(body);
    const db = getDb();

    const rows = await db
      .select()
      .from(schema.users)
      .where(eq(schema.users.email, parsed.email.trim().toLowerCase()))
      .limit(1);

    if (rows.length === 0) {
      throw new TwiggyError({
        code: 'INVALID_CREDENTIALS',
        message: 'Invalid email or password.',
        status: 401,
        nextAction: 'Check your credentials and try again.',
      });
    }

    const user = rows[0];
    const ok = await verifyPassword(parsed.password, user.passwordHash);
    if (!ok) {
      throw new TwiggyError({
        code: 'INVALID_CREDENTIALS',
        message: 'Invalid email or password.',
        status: 401,
        nextAction: 'Check your credentials and try again.',
      });
    }

    const sessionToken = signSessionToken(user.id);
    const res = NextResponse.json({
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
      },
    });
    res.cookies.set(SESSION_COOKIE_NAME, sessionToken, sessionCookieOptions());
    return res;
  } catch (err) {
    return handleApiError(err);
  }
}
