import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { SERVICE } from './config';

// One correlation ID follows a request into its events and jobs.
const als = new AsyncLocalStorage<{ cid: string; causation?: string }>();
export const cid = () => als.getStore()?.cid ?? randomUUID();
export const causation = () => als.getStore()?.causation;
export const withTrace = <T>(c: string | undefined, fn: () => T, causationId?: string): T =>
  als.run({ cid: c || randomUUID(), causation: causationId }, fn);

export function log(msg: string, extra: Record<string, unknown> = {}) {
  console.log(JSON.stringify({ t: new Date().toISOString(), svc: SERVICE, cid: als.getStore()?.cid, msg, ...extra }));
}
