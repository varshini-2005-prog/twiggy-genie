import { NextResponse } from 'next/server';
import { handleApiError } from '@/lib/http';
import { getGroupOrderByCode } from '@/services/group-order-service';

export const dynamic = 'force-dynamic';

export async function GET(
  _req: Request,
  context: { params: Promise<{ code: string }> }
) {
  try {
    const { code } = await context.params;
    const group = await getGroupOrderByCode(code);
    return NextResponse.json({ group });
  } catch (err) {
    return handleApiError(err);
  }
}
