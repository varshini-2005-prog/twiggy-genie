import { NextResponse } from 'next/server';
import {
  SESSION_COOKIE_NAME,
  sessionCookieOptions,
  signSessionToken,
} from '@/lib/auth';
import { handleApiError } from '@/lib/http';
import { RegisterSchema } from '@/lib/schemas';
import { createUserWithProfile } from '@/services/user-service';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  try {
    const body = await req.json();
    const parsed = RegisterSchema.parse(body);

    const created = await createUserWithProfile({
      email: parsed.email,
      password: parsed.password,
      name: parsed.name,
      city: parsed.city ?? 'Bengaluru',
      addressText: parsed.addressText,
      lat: parsed.lat,
      lng: parsed.lng,
      diet: parsed.diet ?? 'veg',
      allergens: parsed.allergens ?? [],
      defaultBudget: parsed.defaultBudget ?? 500,
    });

    const sessionToken = signSessionToken(created.userId);
    const res = NextResponse.json(
      {
        user: {
          id: created.userId,
          email: created.email,
          name: created.name,
        },
        profile: {
          city: created.city,
          lat: created.lat,
          lng: created.lng,
          diet: created.diet,
          allergens: created.allergens,
          defaultBudget: created.defaultBudget,
        },
        token: created.token,
      },
      { status: 201 }
    );
    res.cookies.set(SESSION_COOKIE_NAME, sessionToken, sessionCookieOptions());
    return res;
  } catch (err) {
    return handleApiError(err);
  }
}
