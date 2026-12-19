import { createHash } from 'node:crypto';
import express from 'express';
import { and, eq, sql } from 'drizzle-orm';
import { db, rows } from '../../shared/db';
import { emit } from '../../shared/events';
import { auth, h, HttpError, internal, json } from '../../shared/http';
import { startService } from '../../shared/service';
import { enqueue } from '../../shared/queue';
import { get, put } from '../../shared/storage';
import { drawSheet } from '../../domain/sheet';
import { rng } from '../../domain/random';
import { batchItems, chunks, sheets, uploads } from './schema';

const chunkKey = (sha: string, n: number) => `chunks/${sha}/${n}`;
const received = async (sha: string) => (await db().select().from(chunks).where(eq(chunks.sha, sha))).map((c) => c.n).sort((a, b) => a - b);
const isStored = async (sha: string) => (await db().select().from(sheets).where(eq(sheets.sheetId, sha))).length > 0;

void startService({
  name: 'scanning',
  routes: (a) => {
    // 1. Announce an image by its SHA-256. The answer says which chunks we already have, so uploads resume.
    a.post('/uploads', auth('hub'), json, h(async (req) => {
      const { sha256, size, chunkSize, batchId } = req.body ?? {};
      const hubId = req.user!.role === 'hub' ? req.user!.sub : String(req.body.hubId ?? 'admin');
      if (!/^[0-9a-f]{64}$/.test(sha256) || !(size > 0 && size <= 5_000_000) || !(chunkSize > 0) || !batchId) throw new HttpError(400, 'sha256, size, chunkSize, batchId required');
      await db().insert(batchItems).values({ hubId, batchId, sha: sha256 })
        .onConflictDoUpdate({ target: [batchItems.hubId, batchItems.batchId, batchItems.sha], set: { times: sql`${batchItems.times} + 1` } });
      if (await isStored(sha256)) return { complete: true, duplicate: true, received: [] };
      await db().insert(uploads).values({ sha: sha256, size, chunkSize }).onConflictDoNothing();
      const [u] = await db().select().from(uploads).where(eq(uploads.sha, sha256));
      return { complete: false, chunkSize: u.chunkSize, received: await received(sha256) };
    }));
    a.put('/uploads/:sha/chunks/:n', auth('hub'), express.raw({ type: '*/*', limit: '2mb' }), h(async (req) => {
      const sha = String(req.params.sha), n = Number(req.params.n);
      const [u] = await db().select().from(uploads).where(eq(uploads.sha, sha));
      if (!u || !Number.isInteger(n) || n < 0 || n >= Math.ceil(u.size / u.chunkSize)) throw new HttpError(404, 'no such upload or chunk');
      await put(chunkKey(sha, n), req.body as Buffer);
      await db().insert(chunks).values({ sha, n }).onConflictDoNothing();
    }));
    a.post('/uploads/:sha/complete', auth('hub'), h(async (req) => {
      const sha = String(req.params.sha);
      if (await isStored(sha)) return { complete: true, duplicate: true };
      const [u] = await db().select().from(uploads).where(eq(uploads.sha, sha));
      if (!u) throw new HttpError(404, 'no such upload');
      const have = await received(sha);
      if (have.length !== Math.ceil(u.size / u.chunkSize)) throw new HttpError(409, `missing chunks, have ${have.join(',')}`);
      const body = Buffer.concat(await Promise.all(have.map((n) => get(chunkKey(sha, n)))));
      if (createHash('sha256').update(body).digest('hex') !== sha) {
        await db().delete(chunks).where(eq(chunks.sha, sha));
        throw new HttpError(422, 'checksum mismatch, send the chunks again');
      }
      const imageKey = `sheets/${sha}.png`;
      await put(imageKey, body, 'image/png');
      const hubId = req.user!.sub;
      const added = await db().insert(sheets).values({ sheetId: sha, hubId, imageKey }).onConflictDoNothing().returning();
      if (added.length) await enqueue('ingest', [{ id: sha, data: { sheetId: sha } }]);
      return { complete: true, duplicate: !added.length };
    }));
    // Sheets are synthetic in this project, so the hub screen can ask for one to upload.
    a.get('/sample', auth('hub'), h(async (req, res) => {
      const roll = String(req.query.roll ?? '');
      if (!/^APP\d{7}$/.test(roll)) throw new HttpError(400, 'roll must look like APP0000001');
      const r = rng(Date.now());
      res.type('png').send(drawSheet(roll, Array.from({ length: 150 }, () => [r.int(4)]), { smudged: req.query.smudged === 'true' }));
    }));
    a.get('/review', auth('examiner'), h(async () =>
      db().select({ sheetId: sheets.sheetId, reason: sheets.reason, applicantId: sheets.applicantId }).from(sheets).where(eq(sheets.status, 'REVIEW')).limit(200)));
    a.get('/review/:id/image', auth('examiner'), h(async (req, res) => {
      const [s] = await db().select().from(sheets).where(and(eq(sheets.sheetId, String(req.params.id)), eq(sheets.status, 'REVIEW')));
      if (!s) throw new HttpError(404, 'not in review');
      res.type('png').send(await get(s.imageKey));
    }));
    // {action:'accept', applicantId} or {action:'discard'}
    a.post('/review/:id', auth('examiner'), json, h(async (req) => db().transaction(async (tx) => {
      const [s] = await tx.select().from(sheets).where(eq(sheets.sheetId, String(req.params.id))).for('update');
      if (!s || s.status !== 'REVIEW') throw new HttpError(409, 'not in review');
      const set = (v: Partial<typeof sheets.$inferInsert>) => tx.update(sheets).set(v).where(eq(sheets.sheetId, s.sheetId));
      if (req.body?.action === 'discard') {
        await set({ status: 'DISCARDED' });
      } else {
        const applicantId = String(req.body?.applicantId ?? '');
        if (!/^APP\d{7}$/.test(applicantId)) throw new HttpError(400, 'applicantId required');
        const other = await rows(sql`SELECT 1 FROM sheets WHERE applicant_id = ${applicantId} AND status = 'ACCEPTED'`, tx);
        if (other.length) throw new HttpError(409, 'this candidate already has an accepted sheet');
        await set({ status: 'ACCEPTED', applicantId });
        await emit(tx, 'SheetIngested', { sheetId: s.sheetId, applicantId, answers: s.answers, imageKey: s.imageKey });
      }
      await emit(tx, 'SheetResolved', { sheetId: s.sheetId, outcome: req.body?.action });
      return { ok: true };
    })));
    a.get('/internal/audit', internal, h(async () => ({
      sheets: await rows(sql`SELECT sheet_id AS "sheetId", status, applicant_id AS "applicantId", reason FROM sheets`),
      batches: await db().select().from(batchItems),
    })));
  },
});
