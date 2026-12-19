import { createHash } from 'node:crypto';
import { listen, call } from '../shared/http';
import { sign } from '../shared/auth';
import { env } from '../shared/config';
import { drawSheet } from '../domain/sheet';
import { simulator } from './base';

const scanning = env('SCANNING_URL', 'http://scanning:3000');
const sent = new Set<string>();
const { a } = simulator({}, () => sent.clear());

interface SheetSpec { applicantId: string; answers: number[][]; smudged?: boolean; corrupt?: boolean }

function image(s: SheetSpec) {
  const png = drawSheet(s.applicantId, s.answers, s);
  return s.corrupt ? Buffer.concat([png.subarray(0, 60), Buffer.from(`garbage-${s.applicantId}`)]) : png;
}

/**
 * Uploads a batch in chunks. breakAfterChunks drops the "network" after that many chunks;
 * calling again with the same batch resumes where it stopped.
 */
a.post('/upload', async (req, res, next) => {
  try {
    const { hubId = 'hub1', batchId, sheets, breakAfterChunks = Infinity, chunkSize = 256 } = req.body;
    const headers = { authorization: `Bearer ${sign(hubId, 'hub')}` };
    const out = { shas: [] as string[], completed: 0, duplicates: 0, chunksSent: 0, broke: false };
    for (const spec of sheets as SheetSpec[]) {
      const body = image(spec);
      const sha = createHash('sha256').update(body).digest('hex');
      out.shas.push(sha);
      const state = await call(`${scanning}/uploads`, { headers, body: { sha256: sha, size: body.length, chunkSize, batchId } });
      if (state.duplicate) { out.duplicates++; sent.add(sha); continue; }
      for (let n = 0; n * state.chunkSize < body.length; n++) {
        if (state.received.includes(n)) continue;
        if (out.chunksSent >= breakAfterChunks) { out.broke = true; return void res.json(out); }
        const r = await fetch(`${scanning}/uploads/${sha}/chunks/${n}`, {
          method: 'PUT', headers: { ...headers, 'content-type': 'application/octet-stream' },
          body: new Uint8Array(body.subarray(n * state.chunkSize, (n + 1) * state.chunkSize)),
        });
        if (!r.ok) throw new Error(`chunk upload failed ${r.status}`);
        out.chunksSent++;
      }
      const done = await call(`${scanning}/uploads/${sha}/complete`, { method: 'POST', headers });
      sent.add(sha);
      done.duplicate ? out.duplicates++ : out.completed++;
    }
    res.json(out);
  } catch (e) {
    next(e);
  }
});
a.get('/audit', (_req, res) => { res.json({ sent: [...sent] }); });
listen(a);
