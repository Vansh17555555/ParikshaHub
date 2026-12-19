import http from 'node:http';
import { call } from '../shared/http';
import { num, serviceUrl } from '../shared/config';
import { Role, sign } from '../shared/auth';
import { sleep } from '../shared/chaos';

export const gatewayUrl = serviceUrl('gateway');
export const token = (sub: string, role: Role) => ({ authorization: `Bearer ${sign(sub, role)}` });
export const admin = token('admin', 'admin');
export const controller = token('controller', 'controller');

/** Public API, through the gateway, as a given user. */
export const api = <T = any>(path: string, headers: Record<string, string>, body?: unknown, method?: string) =>
  call<T>(`${gatewayUrl}${path}`, { headers: { 'x-internal-key': '', ...headers }, body, method, timeoutMs: 60_000 });
export const post = <T = any>(path: string, headers: Record<string, string>, body: unknown = {}) => api<T>(path, headers, body, 'POST');

export const internal = <T = any>(service: string, path: string, body?: unknown, method?: string) =>
  call<T>(`${serviceUrl(service)}${path}`, { body, method, timeoutMs: 120_000 });
export const audit = (service: string) => internal(service, service.startsWith('sim-') ? '/audit' : '/internal/audit');
export const control = (sim: string, settings: object) => internal(sim, '/control', settings);

export async function waitFor<T>(what: string, fn: () => Promise<T | false | null | undefined>, timeoutMs = 90_000): Promise<T> {
  const end = Date.now() + timeoutMs * num('WAIT_SCALE', 1); // slow machines wait longer
  let last = '';
  for (;;) {
    try { const v = await fn(); if (v) return v; } catch (e: any) { last = e.message; }
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}${last ? ` (${last})` : ''}`);
    await sleep(300);
  }
}

// ---- kill / start containers through the Docker socket (local runs only) ----
function docker(method: string, path: string): Promise<any> {
  return new Promise((resolve, reject) => {
    const req = http.request({ socketPath: '/var/run/docker.sock', method, path }, (res) => {
      let body = '';
      res.on('data', (d) => (body += d));
      res.on('end', () => ((res.statusCode ?? 500) < 400 ? resolve(body ? JSON.parse(body) : null) : reject(new Error(`docker ${res.statusCode} ${body}`))));
    });
    req.on('error', reject);
    req.end();
  });
}
async function containers(service: string): Promise<string[]> {
  const filters = encodeURIComponent(JSON.stringify({ label: ['com.docker.compose.project=parikshahub', `com.docker.compose.service=${service}`] }));
  const list = await docker('GET', `/containers/json?all=true&filters=${filters}`);
  if (!list.length) throw new Error(`no container for ${service}`);
  return list.map((c: any) => c.Id);
}
export async function kill(service: string) {
  for (const id of await containers(service)) await docker('POST', `/containers/${id}/kill`).catch(() => {});
}
export async function start(service: string) {
  for (const id of await containers(service)) await docker('POST', `/containers/${id}/start`).catch((e) => { if (!/304/.test(e.message)) throw e; });
}
