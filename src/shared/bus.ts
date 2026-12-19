import { sql } from 'drizzle-orm';
import { hostname } from 'node:os';
import { POLL_SCALE } from './config';
import { db, rows, Tx } from './db';
import { Envelope, upcast } from './events';
import { newRedis, redis } from './redis';
import { log, withTrace } from './trace';
import { processedEvents } from './tables';
import { sleep } from './chaos';

export const stream = (producer: string) => `ev:${producer}`;
export const DEAD = 'ev:dead';
const MAX_DELIVERIES = 10;

export type Handler = (tx: Tx, payload: any, e: Envelope) => Promise<void>;
/** consumers[producer][eventType] = handler */
export type Consumers = Record<string, Record<string, Handler>>;

/** Publishes outbox rows. A crash after XADD re-sends, which consumers ignore. */
export async function relay(producer: string) {
  for (;;) {
    try {
      const sent = await db().transaction(async (tx) => {
        const batch = await rows<{ seq: string; envelope: Envelope }>(
          sql`SELECT seq, envelope FROM outbox WHERE published_at IS NULL ORDER BY seq LIMIT 500 FOR UPDATE SKIP LOCKED`, tx);
        if (!batch.length) return 0;
        const p = redis().pipeline();
        for (const r of batch) p.xadd(stream(producer), '*', 'e', JSON.stringify(r.envelope));
        for (const [err] of (await p.exec())!) if (err) throw err;
        await tx.execute(sql`UPDATE outbox SET published_at = now() WHERE seq IN (${sql.join(batch.map((r) => sql`${r.seq}`), sql`, `)})`);
        return batch.length;
      });
      if (!sent) await sleep(100 * POLL_SCALE);
    } catch (e: any) {
      log('relay error', { error: e.message });
      await sleep(1000);
    }
  }
}

export async function handleOnce(consumer: string, e: Envelope, handler: Handler) {
  await withTrace(e.correlationId, () => db().transaction(async (tx) => {
    const first = await tx.insert(processedEvents)
      .values({ consumer, eventId: e.id, type: e.type, correlationId: e.correlationId })
      .onConflictDoNothing().returning();
    if (first.length) await handler(tx, upcast(e).payload, e);
  }), e.id);
}

/** At-least-once delivery: a message is acked only after its transaction commits. */
export async function consume(group: string, consumers: Consumers) {
  const r = newRedis();
  const me = `${hostname()}-${process.pid}`;
  const streams = Object.keys(consumers).map(stream);
  const ensureGroups = async () => {
    for (const s of streams) await r.xgroup('CREATE', s, group, '0', 'MKSTREAM').catch(() => {});
  };
  const process1 = async (s: string, id: string, fields: string[]) => {
    const e: Envelope = JSON.parse(fields[1]);
    const handler = consumers[s.slice(3)][e.type];
    try {
      if (handler) await handleOnce(group, e, handler);
      await r.xack(s, group, id);
    } catch (err: any) {
      const info = (await r.xpending(s, group, id, id, 1)) as any[];
      log('consumer error', { event: e.type, id: e.id, error: err.cause?.message ?? err.message });
      if (Number(info[0]?.[3] ?? 0) >= MAX_DELIVERIES) {
        await r.xadd(DEAD, '*', 'group', group, 'stream', s, 'e', fields[1], 'error', String(err.message));
        await r.xack(s, group, id);
      }
    }
  };
  await ensureGroups();
  let lastClaim = 0;
  for (;;) {
    try {
      if (Date.now() - lastClaim > 2000) { // retry what failed, or what a dead instance left behind
        lastClaim = Date.now();
        for (const s of streams) {
          const [, msgs] = (await r.xautoclaim(s, group, me, 5000, '0', 'COUNT', 100)) as any;
          for (const [id, f] of msgs) await process1(s, id, f);
        }
      }
      const res = (await r.xreadgroup('GROUP', group, me, 'COUNT', 100, 'BLOCK', 1000, 'STREAMS', ...streams, ...streams.map(() => '>'))) as any;
      for (const [s, msgs] of res ?? []) for (const [id, f] of msgs) await process1(s, id, f);
    } catch (err: any) {
      if (String(err.message).includes('NOGROUP')) await ensureGroups();
      else log('consume error', { error: err.message });
      await sleep(500);
    }
  }
}
