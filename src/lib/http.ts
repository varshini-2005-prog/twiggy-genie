import { NextResponse } from 'next/server';
import { ZodError } from 'zod';
import { isTwiggyError } from './errors';

export function handleApiError(err: unknown) {
  if (isTwiggyError(err)) {
    return NextResponse.json(err.toJSON(), { status: err.status });
  }
  if (err instanceof ZodError) {
    return NextResponse.json(
      {
        error: 'VALIDATION_ERROR',
        message: err.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
        next_action: 'Fix the request payload fields and try again.',
      },
      { status: 400 }
    );
  }
  console.error('[Twiggy API error]', err);
  const message = err instanceof Error ? err.message : 'Internal server error';
  return NextResponse.json(
    {
      error: 'INTERNAL_ERROR',
      message,
      next_action: 'Retry in a moment.',
    },
    { status: 500 }
  );
}

export function getClientIp(req: Request): string {
  const fwd = req.headers.get('x-forwarded-for');
  if (fwd) return fwd.split(',')[0].trim();
  return req.headers.get('x-real-ip') ?? 'local';
}
