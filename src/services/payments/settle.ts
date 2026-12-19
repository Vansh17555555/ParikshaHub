import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { db, rows, Tx } from '../../shared/db';
import { emit } from '../../shared/events';
import { call } from '../../shared/http';
import { env } from '../../shared/config';
import { log } from '../../shared/trace';
import { dues, ledger, orders, refunds } from './schema';

export const gateway = env('GATEWAY_URL', 'http://sim-payment:3000');

/** Row lock on what is owed: serialises "start a payment" and "record a payment". */
export const lockDue = (tx: Tx, applicantId: string, purpose: string) =>
  tx.select().from(dues).where(and(eq(dues.applicantId, applicantId), eq(dues.purpose, purpose))).for('update');

export const charged = async (tx: Tx, applicantId: string, purpose: string) =>
  (await tx.select().from(ledger).where(and(eq(ledger.applicantId, applicantId), eq(ledger.purpose, purpose), eq(ledger.kind, 'charge')))).length > 0;

/**
 * The only place money state changes, and only on the gateway's status query.
 * Callbacks are hints that make this run sooner; running it again is harmless.
 */
export async function settle(orderId: string): Promise<string> {
  const [seen] = await db().select().from(orders).where(eq(orders.id, orderId));
  if (!seen) return 'unknown order';
  if (seen.status === 'SUCCESS' || seen.status === 'DUPLICATE') return `already ${seen.status}`;
  const q = await call<{ status: 'SUCCESS' | 'FAILED' | 'PENDING' | 'NOT_FOUND' }>(`${gateway}/status/${orderId}`, { timeoutMs: 3000 });
  return db().transaction(async (tx) => {
    await lockDue(tx, seen.applicantId, seen.purpose);
    const [o] = await tx.select().from(orders).where(eq(orders.id, orderId)).for('update');
    if (o.status === 'SUCCESS' || o.status === 'DUPLICATE') return `already ${o.status}`;
    const set = (status: string) => tx.update(orders).set({ status }).where(eq(orders.id, orderId));
    if (q.status === 'SUCCESS') {
      if (await charged(tx, o.applicantId, o.purpose)) {
        // A second order also took money: give it back.
        await set('DUPLICATE');
        await tx.insert(refunds).values({ key: `dup-${o.id}`, applicantId: o.applicantId, purpose: `dup:${o.id}`, orderId: o.id, amount: o.amount }).onConflictDoNothing();
        return 'duplicate, refunding';
      }
      await set('SUCCESS');
      await tx.insert(ledger).values({ applicantId: o.applicantId, purpose: o.purpose, kind: 'charge', amount: o.amount, orderId: o.id });
      if (o.purpose === 'exam_fee') await emit(tx, 'FeePaid', { applicantId: o.applicantId, waived: false });
      else await emit(tx, 'ObjectionFeePaid', { objectionId: o.purpose.slice('objection:'.length), applicantId: o.applicantId });
      return 'charged';
    }
    // "Not found" for a while means the gateway never got the request.
    const age = Date.now() - o.createdAt.getTime();
    if (q.status === 'FAILED' || (q.status === 'NOT_FOUND' && age > 15_000)) await set('FAILED');
    return q.status;
  });
}

export async function startPayment(applicantId: string, purpose: string) {
  const order = await db().transaction(async (tx) => {
    const [due] = await lockDue(tx, applicantId, purpose);
    if (!due) return null;
    if (await charged(tx, applicantId, purpose)) return { orderId: '', status: 'PAID', amount: due.amount, fresh: false };
    const [pending] = await tx.select().from(orders).where(and(eq(orders.applicantId, applicantId), eq(orders.purpose, purpose), eq(orders.status, 'PENDING')));
    if (pending) return { orderId: pending.id, status: 'PENDING', amount: due.amount, fresh: false };
    const id = `ORD-${randomUUID()}`;
    await tx.insert(orders).values({ id, applicantId, purpose, amount: due.amount, status: 'PENDING' });
    return { orderId: id, status: 'PENDING', amount: due.amount, fresh: true };
  });
  if (order?.fresh) {
    try {
      await call(`${gateway}/pay`, { body: { orderId: order.orderId, amount: order.amount, applicantId, purpose }, timeoutMs: 2000 });
    } catch (e: any) {
      // Unknown outcome. Do not retry and do not fail it: the status query will tell.
      log('gateway call failed, order stays pending', { orderId: order.orderId, error: e.message });
    }
  }
  return order;
}

export const pendingOrders = () => rows<{ id: string }>(
  sql`SELECT id FROM orders WHERE status = 'PENDING' AND created_at < now() - interval '2 seconds' ORDER BY created_at LIMIT 200`);
