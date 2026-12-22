import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { cookies } from 'next/headers';
import { and, eq, isNull } from 'drizzle-orm';
import { getDb, schema } from '@/db';
import { generateOpaqueToken, hashToken } from './confirmation';
import { TwiggyError } from './errors';

export const SESSION_COOKIE_NAME = 'twiggy_session';
const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 7; // 7 days

function getSessionSecret(): string {
  const secret = process.env.SESSION_SECRET;
  if (secret && secret.length >= 16) return secret;
  // Deterministic fallback ONLY for local dev/tests when unset
  if (process.env.NODE_ENV === 'production') {
    throw new Error('SESSION_SECRET must be set in production (at least 16 chars).');
  }
  return 'twiggy-dev-insecure-session-secret-change-me';
}

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, 10);
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

interface SessionPayload {
  userId: string;
  exp: number;
}

export function signSessionToken(userId: string): string {
  const payload: SessionPayload = {
    userId,
    exp: Math.floor(Date.now() / 1000) + SESSION_MAX_AGE_SECONDS,
  };
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(body)
    .digest('base64url');
  return `${body}.${sig}`;
}

export function verifySessionToken(token: string): SessionPayload | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [body, sig] = parts;
    const expected = crypto
      .createHmac('sha256', getSessionSecret())
      .update(body)
      .digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as SessionPayload;
    if (!payload.userId || typeof payload.exp !== 'number') return null;
    if (payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}

export function sessionCookieOptions(maxAge = SESSION_MAX_AGE_SECONDS) {
  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge,
  };
}

export interface AuthenticatedUser {
  id: string;
  email: string;
  name: string;
  isEval: boolean;
}

export async function createApiToken(userId: string, label = 'default'): Promise<string> {
  const db = getDb();
  const rawToken = generateOpaqueToken('twg');
  const tokenHash = hashToken(rawToken);
  await db.insert(schema.apiTokens).values({
    id: generateOpaqueToken('tok'),
    userId,
    tokenHash,
    label,
  });
  return rawToken;
}

export async function authenticateBearerToken(
  authHeader: string | null | undefined
): Promise<AuthenticatedUser | null> {
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  const rawToken = authHeader.slice('Bearer '.length).trim();
  if (!rawToken) return null;

  const db = getDb();
  const tokenHash = hashToken(rawToken);
  const rows = await db
    .select({
      tokenId: schema.apiTokens.id,
      userId: schema.users.id,
      email: schema.users.email,
      name: schema.users.name,
      isEval: schema.users.isEval,
    })
    .from(schema.apiTokens)
    .innerJoin(schema.users, eq(schema.users.id, schema.apiTokens.userId))
    .where(and(eq(schema.apiTokens.tokenHash, tokenHash), isNull(schema.apiTokens.revokedAt)))
    .limit(1);

  if (rows.length === 0) return null;

  // Best-effort lastUsedAt update (do not fail auth if concurrent update fails)
  db.update(schema.apiTokens)
    .set({ lastUsedAt: new Date() })
    .where(eq(schema.apiTokens.id, rows[0].tokenId))
    .catch(() => {});

  return {
    id: rows[0].userId,
    email: rows[0].email,
    name: rows[0].name,
    isEval: rows[0].isEval,
  };
}

export async function getSessionUserFromCookies(): Promise<AuthenticatedUser | null> {
  const store = await cookies();
  const raw = store.get(SESSION_COOKIE_NAME)?.value;
  if (!raw) return null;
  const payload = verifySessionToken(raw);
  if (!payload) return null;

  const db = getDb();
  const rows = await db
    .select({
      id: schema.users.id,
      email: schema.users.email,
      name: schema.users.name,
      isEval: schema.users.isEval,
    })
    .from(schema.users)
    .where(eq(schema.users.id, payload.userId))
    .limit(1);

  return rows[0] ?? null;
}

export async function requireRequestUser(req: Request): Promise<AuthenticatedUser> {
  // 1. Check Bearer token first
  const authHeader = req.headers.get('authorization');
  if (authHeader) {
    const bearerUser = await authenticateBearerToken(authHeader);
    if (!bearerUser) {
      throw new TwiggyError({
        code: 'UNAUTHORIZED',
        message: 'Invalid or revoked bearer token.',
        status: 401,
        nextAction: 'Provide a valid Authorization: Bearer <token> header.',
      });
    }
    return bearerUser;
  }

  // 2. Check httpOnly session cookie
  const cookieHeader = req.headers.get('cookie') ?? '';
  const match = cookieHeader
    .split(';')
    .map((s) => s.trim())
    .find((s) => s.startsWith(`${SESSION_COOKIE_NAME}=`));
  if (match) {
    const value = decodeURIComponent(match.slice(SESSION_COOKIE_NAME.length + 1));
    const payload = verifySessionToken(value);
    if (payload) {
      const db = getDb();
      const rows = await db
        .select({
          id: schema.users.id,
          email: schema.users.email,
          name: schema.users.name,
          isEval: schema.users.isEval,
        })
        .from(schema.users)
        .where(eq(schema.users.id, payload.userId))
        .limit(1);
      if (rows[0]) return rows[0];
    }
  }

  throw new TwiggyError({
    code: 'UNAUTHORIZED',
    message: 'Authentication required.',
    status: 401,
    nextAction: 'Log in or pass Authorization: Bearer <token>.',
  });
}

export async function requireBearerUser(req: Request): Promise<AuthenticatedUser> {
  const user = await authenticateBearerToken(req.headers.get('authorization'));
  if (!user) {
    throw new TwiggyError({
      code: 'UNAUTHORIZED',
      message: 'Valid Bearer token required.',
      status: 401,
      nextAction: 'Obtain a token via /api/eval/token or your profile page and send Authorization: Bearer <token>.',
    });
  }
  return user;
}
