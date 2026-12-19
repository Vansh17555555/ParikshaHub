import { drizzle, NodePgDatabase } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { sql, SQL } from 'drizzle-orm';
import { Pool } from 'pg';
import path from 'node:path';
import { env, num, SERVICE } from './config';

export type Db = NodePgDatabase;
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

let pool: Pool | undefined;
let database: Db | undefined;
export function db(): Db {
  if (!database) {
    pool = new Pool({ connectionString: env('DATABASE_URL'), max: num('PG_POOL', 8) });
    pool.on('error', () => { /* the pool replaces broken connections */ });
    database = drizzle(pool);
  }
  return database;
}

export async function rows<T = Record<string, any>>(q: SQL, on: Db | Tx = db()): Promise<T[]> {
  return (await on.execute(q)).rows as T[];
}

/** `(a, b), (c, d)` for a multi-row insert. */
export const values = (data: unknown[][]) =>
  sql.join(data.map((r) => sql`(${sql.join(r.map((v) => sql`${v}`), sql`, `)})`), sql`, `);

export function chunks<T>(a: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < a.length; i += size) out.push(a.slice(i, i + size));
  return out;
}

export async function migrateService() {
  const c = await (db(), pool!).connect();
  try {
    await c.query('SELECT pg_advisory_lock(42)'); // api and worker may start together
    await migrate(db(), { migrationsFolder: path.resolve('migrations', SERVICE.replace(/-worker$/, '')) });
  } finally {
    await c.query('SELECT pg_advisory_unlock(42)');
    c.release();
  }
}
