import { sql } from 'drizzle-orm';
import { Express } from 'express';
import { db, migrateService, rows } from './db';
import { app, h, internal, listen } from './http';
import { Consumers, consume, relay } from './bus';
import { ensureBucket } from './storage';
import { env, SERVICE } from './config';
import { log } from './trace';
import { sleep } from './chaos';

export interface ServiceDef {
  name: string;
  routes?: (a: Express) => void;
  consumers?: Consumers;
}

export async function retry(what: string, fn: () => Promise<unknown>) {
  for (;;) {
    try { return await fn(); } catch (e: any) { log(`waiting for ${what}`, { error: e.message }); await sleep(1000); }
  }
}

/** Database, relay, consumers and the endpoints every service has. */
export async function startService(def: ServiceDef) {
  await retry('database', migrateService);
  await retry('object storage', ensureBucket);
  const a = app();
  // Everything that happened for one correlation id in this service.
  a.get('/internal/trace/:cid', internal, h(async (req) => ({
    service: def.name,
    published: await rows(sql`SELECT type, envelope->>'occurredAt' AS at, envelope->'payload' AS payload FROM outbox WHERE correlation_id = ${req.params.cid} ORDER BY seq LIMIT 200`),
    consumed: await rows(sql`SELECT type, consumer, processed_at AS at FROM processed_events WHERE correlation_id = ${req.params.cid} ORDER BY processed_at LIMIT 200`),
  })));
  a.get('/internal/outbox-pending', internal, h(async () => ({
    pending: Number((await rows(sql`SELECT count(*) AS n FROM outbox WHERE published_at IS NULL`))[0].n),
  })));
  if (env('ALLOW_RESET', 'true') === 'true')
    a.post('/internal/reset', internal, h(async () => {
      const t = await rows<{ t: string }>(sql`SELECT tablename AS t FROM pg_tables WHERE schemaname = 'public'`);
      await db().execute(sql.raw(`TRUNCATE ${t.map((x) => `"${x.t}"`).join(', ')} RESTART IDENTITY CASCADE`));
    }));
  def.routes?.(a);
  listen(a);
  void relay(def.name);
  if (def.consumers) void consume(SERVICE, def.consumers);
}

/** Worker process: same database, publishes its own outbox, no HTTP API except health. */
export async function startWorker(name: string, run: () => Promise<void> | void) {
  await retry('database', migrateService);
  await retry('object storage', ensureBucket);
  listen(app());
  void relay(name);
  await run();
  log('worker started');
}

/** Periodically re-finds pending work in the database, so a lost queue or crash cannot strand it. */
export function every(ms: number, fn: () => Promise<unknown>) {
  const tick = async () => {
    try { await fn(); } catch (e: any) { log('sweep error', { error: e.cause?.message ?? e.message }); }
    setTimeout(tick, ms);
  };
  setTimeout(tick, ms);
}
