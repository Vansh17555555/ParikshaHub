import { eq } from 'drizzle-orm';
import { db, rows } from '../../shared/db';
import { sql } from 'drizzle-orm';
import { emit } from '../../shared/events';
import { auth, h, HttpError, internal, json } from '../../shared/http';
import { startService } from '../../shared/service';
import { log } from '../../shared/trace';
import { callbacks, dues, ledger, orders, refunds } from './schema';
import { settle, startPayment } from './settle';

const FEE = 500, OBJECTION_FEE = 100;

void startService({
  name: 'payments',
  consumers: {
    applications: {
      ApplicantRegistered: async (tx, p) => {
        await tx.insert(dues).values({ applicantId: p.applicantId, purpose: 'exam_fee', amount: p.waiver ? 0 : FEE }).onConflictDoNothing();
        if (!p.waiver) return;
        const added = await tx.insert(ledger)
          .values({ applicantId: p.applicantId, purpose: 'exam_fee', kind: 'charge', amount: 0, orderId: `WAIVER-${p.applicantId}` })
          .onConflictDoNothing().returning();
        if (added.length) await emit(tx, 'FeePaid', { applicantId: p.applicantId, waived: true });
      },
    },
    scoring: {
      ObjectionFiled: async (tx, p) => {
        await tx.insert(dues).values({ applicantId: p.applicantId, purpose: `objection:${p.objectionId}`, amount: OBJECTION_FEE }).onConflictDoNothing();
      },
      ObjectionDecided: async (tx, p) => {
        if (!p.upheld) return;
        const purpose = `objection:${p.objectionId}`;
        const [c] = await rows<{ order_id: string; amount: number }>(
          sql`SELECT order_id, amount FROM ledger WHERE applicant_id = ${p.applicantId} AND purpose = ${purpose} AND kind = 'charge'`, tx);
        if (!c) throw new Error(`no charge yet for ${purpose}`); // retried later
        await tx.insert(refunds).values({ key: `obj-${p.objectionId}`, applicantId: p.applicantId, purpose, orderId: c.order_id, amount: c.amount }).onConflictDoNothing();
      },
    },
  },
  routes: (a) => {
    a.post('/pay', auth('applicant'), json, h(async (req) => {
      const purpose = String(req.body?.purpose ?? 'exam_fee');
      const order = await startPayment(req.user!.sub, purpose);
      if (!order) throw new HttpError(404, 'nothing to pay for that purpose yet');
      return order;
    }));
    a.post('/internal/pay-many', internal, json, h(async (req) => {
      const items = req.body.items as { applicantId: string; purpose: string }[];
      let next = 0;
      await Promise.all(Array.from({ length: 30 }, async () => {
        while (next < items.length) { const it = items[next++]; await startPayment(it.applicantId, it.purpose); }
      }));
    }));
    // Public: the gateway calls this. Nothing in the body is trusted; we ask the gateway.
    a.post('/callback', json, h(async (req) => {
      const orderId = String(req.body?.orderId ?? '');
      const outcome = await settle(orderId);
      await db().insert(callbacks).values({ orderId, claimed: String(req.body?.status), outcome });
      log('gateway callback', { orderId, outcome });
    }));
    a.get('/me', auth('applicant'), h(async (req) => ({
      orders: await db().select().from(orders).where(eq(orders.applicantId, req.user!.sub)),
      ledger: await db().select().from(ledger).where(eq(ledger.applicantId, req.user!.sub)),
    })));
    a.get('/internal/audit', internal, h(async () => ({
      ledger: await db().select().from(ledger),
      refunds: await db().select().from(refunds),
      pending: (await rows(sql`SELECT count(*)::int AS n FROM orders WHERE status = 'PENDING'`))[0].n,
      callbacks: await db().select().from(callbacks),
    })));
  },
});
