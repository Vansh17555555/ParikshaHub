import { and, eq, sql } from 'drizzle-orm';
import { db, rows, chunks } from '../../shared/db';
import { every, startWorker } from '../../shared/service';
import { enqueue, queue, work } from '../../shared/queue';
import { call, HttpError } from '../../shared/http';
import { env, num } from '../../shared/config';
import { now } from '../../shared/clock';
import { hmac } from '../../shared/auth';
import { log } from '../../shared/trace';
import { departments, deptMessages, notifications } from './schema';

const VENDORS: Record<string, string> = {
  sms: env('SMS_URL', 'http://sim-sms:3000'),
  whatsapp: env('WHATSAPP_URL', 'http://sim-whatsapp:3000'),
  email: env('EMAIL_URL', 'http://sim-whatsapp:3000/email'),
};
const RECEIPT_TIMEOUT: Record<string, number> = { sms: num('SMS_TIMEOUT_MS', 60_000), whatsapp: num('WA_TIMEOUT_MS', 300_000), email: 300_000 };
const NEXT: Record<string, string | undefined> = { sms: 'whatsapp', whatsapp: 'email' };

/**
 * At most one send per channel, ever: the row is claimed before the vendor is called.
 * If the outcome is unknown we do not resend; reconciliation moves to the next channel.
 */
async function send({ id }: { id: string }) {
  const at = await now();
  const [n] = await rows(sql`UPDATE notifications x SET status = 'SENDING', sent_at = ${at} FROM contacts c
    WHERE x.id = ${id} AND x.status = 'QUEUED' AND c.applicant_id = x.applicant_id
    RETURNING x.channel, x.text, c.phone, c.email`);
  if (!n) return;
  try {
    await call(`${VENDORS[n.channel]}/send`, { body: { ref: id, to: n.channel === 'email' ? n.email : n.phone, text: n.text }, timeoutMs: 3000 });
    await db().update(notifications).set({ status: 'SENT' }).where(and(eq(notifications.id, id), eq(notifications.status, 'SENDING')));
  } catch (e) {
    if (e instanceof HttpError) { // the vendor answered "no": certainly not sent, safe to retry
      await db().update(notifications).set({ status: 'QUEUED' }).where(eq(notifications.id, id));
      throw e;
    }
    log('send outcome unknown, left for reconciliation', { id });
  }
}

async function feed(channel: string) {
  const counts = await queue(`notify-${channel}`).getJobCounts('waiting', 'delayed', 'prioritized');
  if (counts.waiting + counts.delayed > 500) return;
  const due = await rows<{ id: string }>(sql`SELECT n.id FROM notifications n JOIN contacts c USING (applicant_id)
    WHERE n.status = 'QUEUED' AND n.channel = ${channel} ORDER BY n.kind, n.id LIMIT 1000`);
  await enqueue(`notify-${channel}`, due.map((d) => ({ id: d.id, data: { id: d.id } })), { attempts: 3 });
}

async function reconcile(channel: string) {
  const open = await rows<{ id: string; sent_at: string }>(sql`SELECT id, sent_at FROM notifications
    WHERE channel = ${channel} AND status IN ('SENDING', 'SENT') ORDER BY sent_at LIMIT 5000`);
  if (!open.length) return;
  const delivered = new Set((await call<{ delivered: string[] }>(`${VENDORS[channel]}/receipts`, { body: { refs: open.map((o) => o.id) } })).delivered);
  for (const part of chunks(open.filter((o) => delivered.has(o.id)), 1000))
    await db().execute(sql`UPDATE notifications SET status = 'DELIVERED' WHERE id IN (${sql.join(part.map((o) => sql`${o.id}`), sql`, `)})`);
  const at = await now();
  const lost = open.filter((o) => !delivered.has(o.id) && at - Number(o.sent_at) > RECEIPT_TIMEOUT[channel]);
  const next = NEXT[channel];
  if (!next) return; // nothing after email: stays visible as not delivered
  for (const { id } of lost) {
    await db().transaction(async (tx) => {
      const [n] = await tx.update(notifications).set({ status: 'UNREACHED' })
        .where(and(eq(notifications.id, id), sql`status IN ('SENDING','SENT')`)).returning();
      if (n) await tx.insert(notifications)
        .values({ id: `${n.applicantId}-${n.kind}-${n.ref}-${next}`, applicantId: n.applicantId, kind: n.kind, ref: n.ref, channel: next, text: n.text })
        .onConflictDoNothing();
    });
  }
}

async function deliverToDepartment({ seq }: { seq: number }) {
  const [m] = await db().select().from(deptMessages).where(eq(deptMessages.seq, seq));
  if (!m || m.deliveredAt) return;
  const [d] = await db().select().from(departments).where(eq(departments.id, m.deptId));
  if (!d) return;
  const payload = { id: m.seq, ...m.body };
  const ts = String(await now());
  try {
    await call(d.endpoint, { body: payload, headers: { 'x-timestamp': ts, 'x-signature': hmac(`${ts}.${JSON.stringify(payload)}`, d.secret) }, timeoutMs: 3000 });
    await db().update(deptMessages).set({ deliveredAt: new Date() }).where(eq(deptMessages.seq, seq));
  } catch (e: any) {
    // Back off in the database, without limit: a department may be down for a day.
    await db().execute(sql`UPDATE dept_messages SET attempts = attempts + 1,
      next_attempt_at = now() + make_interval(secs => least(power(2, least(attempts, 8)), 60)) WHERE seq = ${seq}`);
    log('department unreachable', { dept: m.deptId, error: e.message });
  }
}

void startWorker('notifications', () => {
  // The limiter is shared by all worker copies through Redis.
  work('notify-sms', 20, send, { max: Math.floor(num('SMS_PER_SEC', 100) * 0.09), duration: 100 }); // smooth, a little under the vendor's limit
  work('notify-whatsapp', 20, send, { max: 500, duration: 1000 });
  work('notify-email', 20, send, { max: 500, duration: 1000 });
  work('notify-dept', 5, deliverToDepartment);
  for (const c of Object.keys(VENDORS)) { every(500, () => feed(c)); every(1000, () => reconcile(c)); }
  every(1000, async () => {
    const due = await rows<{ seq: string; attempts: number }>(sql`SELECT seq, attempts FROM dept_messages
      WHERE delivered_at IS NULL AND next_attempt_at <= now() ORDER BY seq LIMIT 500`);
    await enqueue('notify-dept', due.map((d) => ({ id: `${d.seq}-${d.attempts}`, data: { seq: Number(d.seq) } })), { attempts: 1 });
  });
});
