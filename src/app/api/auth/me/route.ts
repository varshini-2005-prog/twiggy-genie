import { NextResponse } from 'next/server';
import { requireRequestUser } from '@/lib/auth';
import { handleApiError } from '@/lib/http';
import { getUserPreferenceMemory, getUserProfile } from '@/services/user-service';
import { getTimeOfDaySuggestion } from '@/lib/suggestions';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const user = await requireRequestUser(req);
    const profile = await getUserProfile(user.id);
    const memory = await getUserPreferenceMemory(user.id);
    const suggestion = getTimeOfDaySuggestion();
    return NextResponse.json({
      user: { id: user.id, email: user.email, name: user.name },
      profile,
      memory,
      suggestion,
    });
  } catch (err) {
    return handleApiError(err);
  }
}
