import express, { NextFunction, Request, Response } from 'express';
import { INTERNAL_KEY, num } from './config';
import { Role, User, verify } from './auth';
import { log, withTrace, cid } from './trace';

export class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export type Req = Request & { user?: User };

export function app() {
  const a = express();
  a.disable('x-powered-by');
  a.use((req, res, next) => withTrace(req.header('x-correlation-id'), () => {
    res.setHeader('x-correlation-id', cid());
    next();
  }));
  a.get('/health', (_req, res) => { res.json({ ok: true }); });
  return a;
}

export const json = express.json({ limit: '5mb' });

/** Route wrapper: the return value is the JSON response. */
export const h = (fn: (req: Req, res: Response) => Promise<unknown>) => async (req: Request, res: Response, next: NextFunction) => {
  try {
    const out = await fn(req as Req, res);
    if (!res.headersSent) res.json(out ?? { ok: true });
  } catch (e) {
    next(e);
  }
};

export const auth = (...roles: Role[]) => (req: Request, res: Response, next: NextFunction) => {
  const u = verify((req.header('authorization') ?? '').replace(/^Bearer /, ''));
  if (!u) return void res.status(401).json({ error: 'login required' });
  if (roles.length && !roles.includes(u.role) && u.role !== 'admin') return void res.status(403).json({ error: 'not allowed' });
  (req as Req).user = u;
  next();
};

export const internal = (req: Request, res: Response, next: NextFunction) =>
  req.header('x-internal-key') === INTERNAL_KEY ? next() : void res.status(403).json({ error: 'internal only' });

export function listen(a: express.Express, port = num('PORT', 3000)) {
  a.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    const status = err instanceof HttpError ? err.status : err.status ?? 500;
    if (status >= 500) log('request error', { error: err.cause?.message ?? err.message, stack: err.stack });
    res.status(status).json({ error: status >= 500 ? 'internal error' : err.message });
  });
  return a.listen(port, () => log('listening', { port }));
}

export async function call<T = any>(url: string, opts: { method?: string; body?: unknown; headers?: Record<string, string>; timeoutMs?: number } = {}): Promise<T> {
  const res = await fetch(url, {
    method: opts.method ?? (opts.body === undefined ? 'GET' : 'POST'),
    headers: { 'content-type': 'application/json', 'x-internal-key': INTERNAL_KEY, 'x-correlation-id': cid(), ...opts.headers },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000),
  });
  const text = await res.text();
  if (!res.ok) throw new HttpError(res.status, `${res.status} ${url}: ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : (undefined as T);
}
