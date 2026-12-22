import { NextResponse } from 'next/server';
import { requireRequestUser } from '@/lib/auth';
import { handleApiError } from '@/lib/http';
import { ProfileUpdateSchema } from '@/lib/schemas';
import { getUserProfile, updateUserProfile } from '@/services/user-service';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const user = await requireRequestUser(req);
    const profile = await getUserProfile(user.id);
    return NextResponse.json({ profile });
  } catch (err) {
    return handleApiError(err);
  }
}

export async function PATCH(req: Request) {
  try {
    const user = await requireRequestUser(req);
    const body = await req.json();
    const parsed = ProfileUpdateSchema.parse(body);
    const profile = await updateUserProfile(user.id, parsed);
    return NextResponse.json({ profile });
  } catch (err) {
    return handleApiError(err);
  }
}
