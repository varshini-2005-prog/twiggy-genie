import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import { EvalTokenRequestSchema } from '@/lib/schemas';
import { checkRateLimit } from '@/lib/rate-limit';
import { getClientIp, handleApiError } from '@/lib/http';
import { createUserWithProfile } from '@/services/user-service';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  try {
    const ip = getClientIp(req);
    const maxPerMinute = Number(process.env.EVAL_TOKEN_RATE_LIMIT ?? '120');
    const limit = checkRateLimit(
      `eval-token:${ip}`,
      Number.isFinite(maxPerMinute) && maxPerMinute > 0 ? maxPerMinute : 120,
      60_000
    );

    if (!limit.allowed) {
      return NextResponse.json(
        {
          error: 'RATE_LIMITED',
          message: 'Too many eval token requests. Please slow down.',
          next_action: 'Wait a few seconds before calling /api/eval/token again.',
        },
        {
          status: 429,
          headers: {
            'Retry-After': String(Math.max(1, Math.ceil((limit.resetAtMs - Date.now()) / 1000))),
          },
        }
      );
    }

    const body = await req.json();
    const parsed = EvalTokenRequestSchema.parse(body);

    const suffix = crypto.randomBytes(6).toString('hex');
    const email = `eval-${suffix}@eval.twiggy.local`;
    const randomPassword = crypto.randomBytes(24).toString('base64url');

    const created = await createUserWithProfile({
      email,
      password: randomPassword,
      name: `Eval User ${suffix}`,
      city: parsed.city,
      diet: parsed.diet,
      allergens: parsed.allergens,
      defaultBudget: parsed.budget,
      isEval: true,
    });

    // Exact contract required by automated tests: {"token":"..."}
    return NextResponse.json({ token: created.token }, { status: 201 });
  } catch (err) {
    return handleApiError(err);
  }
}
