import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import * as schema from '@shared/schema';
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: process.env.VERCEL ? 3 : 10,
  connectionTimeoutMillis: 20000,
});
pool.on('error', (error) => console.error('Idle database connection failed', error.name));
export const db = drizzle(pool, { schema });
