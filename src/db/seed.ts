import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import { sql } from 'drizzle-orm';
import { getDb, schema } from './index';

dotenv.config({ path: '.env.local' });
dotenv.config();

interface RawRestaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}

interface RawDish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: 'veg' | 'egg' | 'nonveg';
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
}

export function loadDataset(baseDir?: string) {
  const root = baseDir ?? path.resolve(process.cwd(), 'data', 'twiggy_genie_v1');
  const restaurantsRaw = JSON.parse(
    fs.readFileSync(path.join(root, 'restaurants.json'), 'utf8')
  ) as RawRestaurant[];
  const dishesRaw = JSON.parse(
    fs.readFileSync(path.join(root, 'dishes.json'), 'utf8')
  ) as RawDish[];
  return { restaurantsRaw, dishesRaw };
}

export async function seedDatabase(db = getDb(), baseDir?: string) {
  const { restaurantsRaw, dishesRaw } = loadDataset(baseDir);

  // Idempotent upsert of all 120 restaurants, keeping exact dataset IDs
  for (let i = 0; i < restaurantsRaw.length; i += 40) {
    const chunk = restaurantsRaw.slice(i, i + 40).map((r) => ({
      id: r.id,
      name: r.name,
      city: r.city,
      cuisine: r.cuisine,
      description: r.description ?? '',
      lat: r.lat,
      lng: r.lng,
      rating: r.rating,
      openHours: r.open_hours,
      isOpen: r.is_open,
      priceBand: r.price_band,
    }));

    await db
      .insert(schema.restaurants)
      .values(chunk)
      .onConflictDoUpdate({
        target: schema.restaurants.id,
        set: {
          name: sql`excluded.name`,
          city: sql`excluded.city`,
          cuisine: sql`excluded.cuisine`,
          description: sql`excluded.description`,
          lat: sql`excluded.lat`,
          lng: sql`excluded.lng`,
          rating: sql`excluded.rating`,
          openHours: sql`excluded.open_hours`,
          isOpen: sql`excluded.is_open`,
          priceBand: sql`excluded.price_band`,
        },
      });
  }

  // Idempotent upsert of all 3,000 dishes, keeping exact dataset IDs
  for (let i = 0; i < dishesRaw.length; i += 200) {
    const chunk = dishesRaw.slice(i, i + 200).map((d) => ({
      id: d.id,
      restaurantId: d.restaurant_id,
      name: d.name,
      vegType: d.veg_type,
      jainFriendly: Boolean(d.jain_friendly),
      spiceLevel: Math.round(d.spice_level),
      allergens: Array.isArray(d.allergens) ? d.allergens : [],
      price: Math.round(d.price),
      prepMinutes: Math.round(d.prep_minutes),
      rating: d.rating,
    }));

    await db
      .insert(schema.dishes)
      .values(chunk)
      .onConflictDoUpdate({
        target: schema.dishes.id,
        set: {
          restaurantId: sql`excluded.restaurant_id`,
          name: sql`excluded.name`,
          vegType: sql`excluded.veg_type`,
          jainFriendly: sql`excluded.jain_friendly`,
          spiceLevel: sql`excluded.spice_level`,
          allergens: sql`excluded.allergens`,
          price: sql`excluded.price`,
          prepMinutes: sql`excluded.prep_minutes`,
          rating: sql`excluded.rating`,
        },
      });
  }

  return { restaurantsCount: restaurantsRaw.length, dishesCount: dishesRaw.length };
}

// Run as script when invoked directly
const isMain =
  typeof process !== 'undefined' &&
  process.argv[1] &&
  path.resolve(process.argv[1]).endsWith(path.join('src', 'db', 'seed.ts'));

if (isMain) {
  seedDatabase()
    .then((res) => {
      console.log(`Seeded ${res.restaurantsCount} restaurants and ${res.dishesCount} dishes.`);
    })
    .catch((err) => {
      console.error('Seed failed:', err);
      process.exit(1);
    });
}
