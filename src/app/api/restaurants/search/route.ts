import { NextResponse } from 'next/server';
import { requireRequestUser } from '@/lib/auth';
import { handleApiError } from '@/lib/http';
import { SearchRestaurantsInputSchema } from '@/lib/schemas';
import { searchRestaurants } from '@/services/commerce-service';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const user = await requireRequestUser(req);
    const { searchParams } = new URL(req.url);
    const num = (k: string) => {
      const v = searchParams.get(k);
      return v !== null && v !== '' ? Number(v) : undefined;
    };
    const bool = (k: string) => {
      const v = searchParams.get(k);
      if (v === 'true' || v === '1') return true;
      if (v === 'false' || v === '0') return false;
      return undefined;
    };
    const parsed = SearchRestaurantsInputSchema.parse({
      city: searchParams.get('city') || undefined,
      cuisine: searchParams.get('cuisine') || undefined,
      dish_query: searchParams.get('dish_query') || searchParams.get('q') || undefined,
      veg: bool('veg'),
      min_spice: num('min_spice'),
      max_spice: num('max_spice'),
      max_price: num('max_price'),
      min_rating: num('min_rating'),
      max_eta: num('max_eta'),
      open_only: bool('open_only') ?? true,
      restaurant_name: searchParams.get('restaurant_name') || undefined,
      limit: num('limit') ?? 10,
    });
    const result = await searchRestaurants(user.id, parsed);
    return NextResponse.json(result);
  } catch (err) {
    return handleApiError(err);
  }
}

export async function POST(req: Request) {
  try {
    const user = await requireRequestUser(req);
    const body = await req.json();
    const parsed = SearchRestaurantsInputSchema.parse(body);
    const result = await searchRestaurants(user.id, parsed);
    return NextResponse.json(result);
  } catch (err) {
    return handleApiError(err);
  }
}
