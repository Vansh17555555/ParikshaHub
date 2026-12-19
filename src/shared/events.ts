import { randomUUID } from 'node:crypto';
import { outbox } from './tables';
import { causation, cid } from './trace';
import { SERVICE } from './config';
import type { Tx } from './db';

export interface Envelope<P = any> {
  id: string;
  type: string;
  schemaVersion: number;
  occurredAt: string;
  producer: string;
  correlationId: string;
  causationId?: string;
  payload: P;
}

/** Current schema version per event type; unlisted types are version 1. */
export const VERSIONS: Record<string, number> = {};
/** UPCASTERS[type][n] turns a version-n payload into version n+1. */
export const UPCASTERS: Record<string, Record<number, (p: any) => any>> = {};

export function upcast(e: Envelope): Envelope {
  let { payload, schemaVersion } = e;
  while (UPCASTERS[e.type]?.[schemaVersion]) payload = UPCASTERS[e.type][schemaVersion++](payload);
  return { ...e, payload, schemaVersion };
}

/** Outbox: the event is stored in the same transaction as the state it announces. */
export async function emit(tx: Tx, type: string, payload: unknown) {
  const e: Envelope = {
    id: randomUUID(), type, schemaVersion: VERSIONS[type] ?? 1, occurredAt: new Date().toISOString(),
    producer: SERVICE.replace(/-worker$/, ''), correlationId: cid(), causationId: causation(), payload,
  };
  await tx.insert(outbox).values({ id: e.id, type, correlationId: e.correlationId, envelope: e });
}

export async function emitMany(tx: Tx, type: string, payloads: unknown[]) {
  const base = { type, schemaVersion: VERSIONS[type] ?? 1, producer: SERVICE.replace(/-worker$/, ''), correlationId: cid(), causationId: causation() };
  for (let i = 0; i < payloads.length; i += 1000) {
    await tx.insert(outbox).values(payloads.slice(i, i + 1000).map((payload) => {
      const e: Envelope = { id: randomUUID(), occurredAt: new Date().toISOString(), ...base, payload };
      return { id: e.id, type, correlationId: e.correlationId, envelope: e };
    }));
  }
}
