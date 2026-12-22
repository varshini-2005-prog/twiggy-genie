import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireRequestUser } from '@/lib/auth';
import { handleApiError } from '@/lib/http';
import { addGroupOrderItem } from '@/services/group-order-service';

export const dynamic = 'force-dynamic';

const AddGroupItemSchema = z.object({
  dish_id: z.string().min(1),
  quantity: z.number().int().min(1).max(20).default(1),
  member_name: z.string().min(1).max(60).optional(),
});

export async function POST(
  req: Request,
  context: { params: Promise<{ code: string }> }
) {
  try {
    const user = await requireRequestUser(req);
    const { code } = await context.params;
    const body = await req.json();
    const parsed = AddGroupItemSchema.parse(body);
    const group = await addGroupOrderItem({
      code,
      userId: user.id,
      memberName: parsed.member_name ?? user.name ?? 'Guest',
      dishId: parsed.dish_id,
      quantity: parsed.quantity,
    });
    return NextResponse.json({ group });
  } catch (err) {
    return handleApiError(err);
  }
}
