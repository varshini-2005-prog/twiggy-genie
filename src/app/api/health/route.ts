import { NextResponse } from 'next/server';
import { getNow } from '@/lib/clock';

export const dynamic = 'force-dynamic';

export async function GET() {
  return NextResponse.json({
    ok: true,
    service: 'twiggy-genie',
    timestamp: getNow().toISOString(),
  });
}
