import { NextResponse } from 'next/server';
import { requireRequestUser } from '@/lib/auth';
import { handleApiError } from '@/lib/http';
import { getMenu } from '@/services/commerce-service';

export const dynamic = 'force-dynamic';

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireRequestUser(req);
    const { id } = await context.params;
    const { searchParams } = new URL(req.url);
    const includeUnsafe = searchParams.get('include_unsafe') === 'true';
    const result = await getMenu(user.id, {
      restaurant_id: id,
      include_unsafe: includeUnsafe,
    });
    return NextResponse.json(result);
  } catch (err) {
    return handleApiError(err);
  }
}
