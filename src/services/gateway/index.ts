import path from 'node:path';
import express from 'express';
import { eq } from 'drizzle-orm';
import { db } from '../../shared/db';
import { auth, call, h, HttpError, internal, json } from '../../shared/http';
import { startService, retry } from '../../shared/service';
import { checkPassword, hashPassword, Role, sign } from '../../shared/auth';
import { env, serviceUrl } from '../../shared/config';
import { now, setTime, advance, resetClock } from '../../shared/clock';
import { queue, QUEUES } from '../../shared/queue';
import { redis } from '../../shared/redis';
import { DEAD } from '../../shared/bus';
import { cid } from '../../shared/trace';
import { users } from './schema';

const SERVICES = ['applications', 'payments', 'allocation', 'admitcards', 'scanning', 'scoring', 'results', 'notifications'];
const PASSWORD = env('DEMO_PASSWORD', 'demo1234');
const demoHash = hashPassword(PASSWORD);
const departments = Array.from({ length: 40 }, (_, i) => `D${String(i + 1).padStart(2, '0')}`);
const STAFF: [string, Role][] = [['admin', 'admin'], ['controller', 'controller'], ['examiner', 'examiner'], ['centre', 'centre'], ['hub1', 'hub'], ['hub2', 'hub'],
  ...departments.map((d): [string, Role] => [d, 'department'])];
// The admin can move the clock, so a public deployment gives it its own password.
const adminHash = env('ADMIN_PASSWORD') ? hashPassword(env('ADMIN_PASSWORD')) : demoHash;
const seedStaff = () => db().insert(users).values(STAFF.map(([username, role]) => ({ username, role, password: role === 'admin' ? adminHash : demoHash }))).onConflictDoNothing();

async function proxy(req: express.Request, res: express.Response) {
  const service = String(req.params.service);
  const target = new URL(req.url, serviceUrl(service));
  if (!SERVICES.includes(service) || /^\/+internal/i.test(decodeURIComponent(target.pathname))) return void res.status(404).json({ error: 'not found' });
  const headers: Record<string, string> = { 'x-correlation-id': cid() };
  for (const k of ['authorization', 'content-type']) if (req.headers[k]) headers[k] = String(req.headers[k]);
  const hasBody = !['GET', 'HEAD'].includes(req.method);
  try {
    const up = await fetch(target, { method: req.method, headers, body: hasBody ? (req as any) : undefined, duplex: 'half', signal: AbortSignal.timeout(30_000) } as any);
    res.status(up.status).type(up.headers.get('content-type') ?? 'application/json').send(Buffer.from(await up.arrayBuffer()));
  } catch {
    res.status(503).json({ error: `${service} is unavailable, try again` });
  }
}

void startService({
  name: 'gateway',
  consumers: {
    applications: {
      ApplicantRegistered: async (tx, p) => { await tx.insert(users).values({ username: p.applicantId, role: 'applicant', password: demoHash }).onConflictDoNothing(); },
    },
  },
  routes: (a) => {
    a.post('/internal/seed-staff', internal, h(async () => { await seedStaff(); }));
    a.use('/api/:service', (req, res, next) => void proxy(req, res).catch(next));
    a.post('/auth/login', json, h(async (req) => {
      const [u] = await db().select().from(users).where(eq(users.username, String(req.body?.username ?? '')));
      if (!u || !checkPassword(String(req.body?.password ?? ''), u.password)) throw new HttpError(401, 'wrong username or password');
      return { token: sign(u.username, u.role as Role), role: u.role, username: u.username };
    }));
    a.get('/public/time', h(async () => ({ now: await now() })));
    // {set: ISO time} | {advanceMs} | {reset: true}
    a.post('/admin/clock', auth('admin'), json, h(async (req) => {
      if (req.body?.set) await setTime(Date.parse(req.body.set));
      if (req.body?.advanceMs) await advance(Number(req.body.advanceMs));
      if (req.body?.reset) await resetClock();
      return { now: new Date(await now()).toISOString() };
    }));
    // Everything that happened for one correlation id, across services.
    a.get('/admin/trace/:cid', auth('admin'), h(async (req) => Promise.all(SERVICES.map((s) =>
      call(`${serviceUrl(s)}/internal/trace/${encodeURIComponent(String(req.params.cid))}`).catch(() => ({ service: s, unavailable: true }))))));
    a.get('/admin/queues', auth('admin'), h(async () => ({
      queues: Object.fromEntries(await Promise.all(QUEUES.map(async (q) => [q, await queue(q).getJobCounts('waiting', 'active', 'delayed', 'failed')]))),
      deadEvents: await redis().xlen(DEAD),
    })));
    const web = path.resolve('web/dist');
    a.use(express.static(web));
    a.get('/verify', (_req, res) => { res.sendFile(path.join(web, 'index.html')); });
  },
}).then(() => retry('staff users', async () => { await seedStaff(); }));
