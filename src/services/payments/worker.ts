import { and, eq } from 'drizzle-orm';
import { db } from '../../shared/db';
import { emit } from '../../shared/events';
import { call } from '../../shared/http';
import { every, startWorker } from '../../shared/service';
import { enqueue, work } from '../../shared/queue';
import { ledger, refunds } from './schema';
import { gateway, pendingOrders, settle } from './settle';

async function refund(key: string) {
  const [r] = await db().select().from(refunds).where(eq(refunds.key, key));
  if (!r || r.status === 'DONE') return;
  // Same key every time: the gateway pays once even if we ask many times.
  await call(`${gateway}/refund`, { body: { key: r.key, orderId: r.orderId, amount: r.amount }, timeoutMs: 3000 });
  await db().transaction(async (tx) => {
    const done = await tx.update(refunds).set({ status: 'DONE' }).where(and(eq(refunds.key, key), eq(refunds.status, 'PENDING'))).returning();
    if (!done.length) return;
    await tx.insert(ledger).values({ applicantId: r.applicantId, purpose: r.purpose, kind: 'refund', amount: r.amount, orderId: r.orderId }).onConflictDoNothing();
    if (r.purpose.startsWith('objection:'))
      await emit(tx, 'RefundIssued', { objectionId: r.purpose.slice('objection:'.length), applicantId: r.applicantId, amount: r.amount });
  });
}

void startWorker('payments', () => {
  work<{ key: string }>('refund', 10, (d) => refund(d.key));
  every(1000, async () => {
    const due = await db().select().from(refunds).where(eq(refunds.status, 'PENDING')).limit(1000);
    await enqueue('refund', due.map((r) => ({ id: r.key, data: { key: r.key } })));
  });
  every(2000, async () => {
    for (const o of await pendingOrders()) await settle(o.id).catch(() => {});
  });
});
