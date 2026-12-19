import { eq, sql } from 'drizzle-orm';
import { db, rows, chunks, Tx } from '../../shared/db';
import { emit, emitMany } from '../../shared/events';
import { auth, h, HttpError, internal, json } from '../../shared/http';
import { startService } from '../../shared/service';
import { now } from '../../shared/clock';
import { get, put } from '../../shared/storage';
import { demoPhoto } from '../../shared/photo';
import { decodePng } from '../../domain/png';
import { applicantId } from '../../domain/sheet';
import { applicants, applicantSeq } from './schema';

interface NewApplicant {
  name: string; dob: string; phone: string; email: string; prefs: string[];
  needsGround?: boolean; needsScribe?: boolean; waiver?: boolean; appliedAt?: number;
}

function validate(a: NewApplicant) {
  if (!a?.name || !/^\d{4}-\d{2}-\d{2}$/.test(a.dob ?? '') || !a.phone || !a.email) throw new HttpError(400, 'name, dob (YYYY-MM-DD), phone and email are required');
  if (!Array.isArray(a.prefs) || a.prefs.length !== 3 || new Set(a.prefs).size !== 3) throw new HttpError(400, 'give 3 different district preferences');
}

const photoKey = (id: string, v: number) => `photos/${id}/v${v}.png`;

async function register(tx: Tx, list: NewApplicant[]) {
  // The counter is taken inside the same transaction, so ids follow commit order.
  const ids = await rows<{ id: number }>(sql`INSERT INTO applicant_counter SELECT nextval(pg_get_serial_sequence('applicant_counter','id')) FROM generate_series(1, ${list.length}) RETURNING id`, tx);
  const at = await now();
  const out = await Promise.all(list.map(async (a, i) => {
    const n = Number(ids[i].id);
    const id = applicantId(n);
    await put(photoKey(id, 1), demoPhoto(n, 1), 'image/png');
    return {
      id, name: a.name, dob: a.dob, phone: a.phone, email: a.email, prefs: a.prefs, appliedAt: a.appliedAt ?? at,
      needsGround: !!a.needsGround, needsScribe: !!a.needsScribe, waiver: !!a.waiver, photoKey: photoKey(id, 1),
    };
  }));
  await tx.insert(applicants).values(out);
  await emitMany(tx, 'ApplicantRegistered', out.map(({ id, ...rest }) => ({ applicantId: id, ...rest, photoVersion: 1 })));
  return out.map((a) => a.id);
}

void startService({
  name: 'applications',
  consumers: {
    payments: {
      FeePaid: async (tx, p) => { await tx.update(applicants).set({ feePaid: true }).where(eq(applicants.id, p.applicantId)); },
    },
  },
  routes: (a) => {
    a.post('/applicants', json, h(async (req) => {
      validate(req.body);
      const { appliedAt: _ignored, ...body } = req.body; // the server decides the application time
      const [id] = await db().transaction((tx) => register(tx, [body]));
      return { applicantId: id };
    }));
    a.post('/internal/applicants', internal, json, h(async (req) => {
      const ids: string[] = [];
      for (const part of chunks(req.body.applicants as NewApplicant[], 200)) ids.push(...await db().transaction((tx) => register(tx, part)));
      return { ids };
    }));
    a.get('/applicants/me', auth('applicant'), h(async (req) => {
      const [row] = await db().select().from(applicants).where(eq(applicants.id, req.user!.sub));
      if (!row) throw new HttpError(404, 'not found');
      return row;
    }));
    a.get('/applicants/me/photo', auth('applicant'), h(async (req, res) => {
      const [row] = await db().select().from(applicants).where(eq(applicants.id, req.user!.sub));
      if (!row) throw new HttpError(404, 'not found');
      res.type('png').send(await get(row.photoKey));
    }));
    // Body: {pngBase64} or empty for a new generated photo.
    a.put('/applicants/me/photo', auth('applicant'), json, h(async (req) => {
      const id = req.user!.sub;
      return db().transaction(async (tx) => {
        const [row] = await tx.select().from(applicants).where(eq(applicants.id, id)).for('update');
        if (!row) throw new HttpError(404, 'not found');
        const version = row.photoVersion + 1;
        const png = req.body?.pngBase64 ? Buffer.from(req.body.pngBase64, 'base64') : demoPhoto(Number(id.slice(3)), version);
        if (png.length > 1_000_000) throw new HttpError(400, 'photo too large');
        try { if (req.body?.pngBase64) decodePng(png); } catch { throw new HttpError(400, 'only 8-bit grayscale PNG is accepted'); }
        const key = photoKey(id, version);
        await put(key, png, 'image/png');
        await tx.update(applicants).set({ photoKey: key, photoVersion: version }).where(eq(applicants.id, id));
        await emit(tx, 'PhotoUpdated', { applicantId: id, photoKey: key, photoVersion: version });
        return { photoVersion: version };
      });
    }));
  },
});
void applicantSeq;
