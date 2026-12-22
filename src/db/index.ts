import { drizzle as drizzleNeon } from 'drizzle-orm/neon-http';
import { neon } from '@neondatabase/serverless';
import * as schema from './schema';

export type AppDatabase = ReturnType<typeof createNeonDb>;

function createNeonDb(url: string) {
  const sql = neon(url);
  return drizzleNeon(sql, { schema });
}

let cachedDb: AppDatabase | null = null;
let overrideDb: AppDatabase | null = null;

/**
 * Allows tests to swap in a PGlite-backed Drizzle instance sharing the same schema.
 */
export function setDatabaseForTesting(testDb: AppDatabase | null) {
  overrideDb = testDb;
}

export function getDb(): AppDatabase {
  if (overrideDb) return overrideDb;
  if (cachedDb) return cachedDb;
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error(
      'DATABASE_URL is not set. Add your Neon Postgres connection string to .env.local or environment variables.'
    );
  }
  cachedDb = createNeonDb(url);
  return cachedDb;
}

export { schema };
