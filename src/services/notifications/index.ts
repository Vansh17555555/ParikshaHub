import { eq, sql } from 'drizzle-orm';
import { db, rows, chunks } from '../../shared/db';
import { auth, h, internal, json } from '../../shared/http';
import { startService } from '../../shared/service';
import { num } from '../../shared/config';
import { alerts, contacts, departments, deptMessages, notifications } from './schema';

const SMS_LIMIT = num('RESULT_SMS_LIMIT', 180_000); // what SMS can carry in 30 minutes; the rest goes by WhatsApp

async function notify(tx: any, items: { applicantId: string; kind: string; ref: number; channel: string; text: string }[]) {
  for (const part of chunks(items, 1000))
    await tx.insert(notifications).values(part.map((n) => ({ ...n, id: `${n.applicantId}-${n.kind}-${n.ref}-${n.channel}` }))).onConflictDoNothing();
}

const results = async (tx: any, p: any) => notify(tx, p.rows.map((r: any, i: number) => ({
  applicantId: r.applicantId, kind: 'result', ref: p.revision, channel: p.offset + i < SMS_LIMIT ? 'sms' : 'whatsapp',
  text: p.revision === 1 ? 'Your result is published. Log in to ParikshaHub.' : `Your result was corrected (revision ${p.revision}): ${p.reason}`,
})));

void startService({
  name: 'notifications',
  consumers: {
    applications: {
      ApplicantRegistered: async (tx, p) => { await tx.insert(contacts).values({ applicantId: p.applicantId, phone: p.phone, email: p.email }).onConflictDoNothing(); },
    },
    results: {
      ResultPublished: results,
      ResultRevised: results,
      SelectionChanged: async (tx, p) => { await tx.insert(deptMessages).values({ deptId: p.deptId, revision: p.revision, body: p }).onConflictDoNothing(); },
    },
    admitcards: {
      AdmitCardIssued: async (tx, p) => {
        if (p.reason === 'reallocation')
          await notify(tx, [{ applicantId: p.applicantId, kind: 'card', ref: p.version, channel: 'sms', text: `Your centre changed to ${p.centreName}. Download your new admit card.` }]);
      },
    },
    scanning: {
      SheetRejected: async (tx, p) => { await tx.insert(alerts).values({ id: p.sheetId, kind: 'corrupt_sheet', detail: p }).onConflictDoNothing(); },
    },
  },
  routes: (a) => {
    a.post('/internal/departments', internal, json, h(async (req) => { await db().insert(departments).values(req.body.departments).onConflictDoNothing(); }));
    // Pull feed: a department that was down reads everything after its cursor.
    a.get('/feed', auth('department'), h(async (req) => {
      const dept = req.user!.role === 'admin' ? String(req.query.dept) : req.user!.sub;
      const items = await rows(sql`SELECT seq::int AS seq, revision, body, delivered_at AS "deliveredAt" FROM dept_messages
        WHERE dept_id = ${dept} AND seq > ${Number(req.query.cursor ?? 0)} ORDER BY seq LIMIT 100`);
      return { items, cursor: items.length ? items[items.length - 1].seq : Number(req.query.cursor ?? 0) };
    }));
    a.get('/alerts', auth('hub', 'examiner'), h(async () => db().select().from(alerts).orderBy(sql`at DESC`).limit(100)));
    a.get('/me', auth('applicant'), h(async (req) => db().select().from(notifications).where(eq(notifications.applicantId, req.user!.sub))));
    a.get('/internal/audit', internal, h(async () => ({
      notifications: await db().select().from(notifications),
      departments: await rows(sql`SELECT dept_id AS "deptId", revision, delivered_at AS "deliveredAt", attempts FROM dept_messages`),
      alerts: await db().select().from(alerts),
    })));
  },
});
