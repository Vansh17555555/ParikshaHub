import { createHash } from 'node:crypto';
import { Express } from 'express';
import { now } from '../shared/clock';

export interface Message { ref: string; to: string; delivered: boolean; at: number; real: number }
export interface Switches { dropRate: number; receiptDelayMs: number; perSecond: number; down: boolean }

/** A message vendor: rate limit, silent drops, delivery receipts that arrive late. */
export function vendor(a: Express, prefix: string, control: Switches, log: Message[]) {
  let window: number[] = [];
  a.post(`${prefix}/send`, async (req, res) => {
    if (control.down) return void res.status(503).json({ error: 'down' });
    const real = Date.now();
    window = window.filter((t) => real - t < 1000);
    if (control.perSecond && window.length >= control.perSecond) return void res.status(429).json({ error: 'rate limited' });
    window.push(real);
    const { ref, to } = req.body;
    // Which messages are dropped depends only on the reference, so a run can be repeated.
    const dropped = createHash('sha256').update(ref).digest().readUInt16BE(0) / 65536 < control.dropRate;
    log.push({ ref, to, delivered: !dropped, at: await now(), real });
    res.json({ accepted: true });
  });
  a.post(`${prefix}/receipts`, async (req, res) => {
    const t = await now();
    const done = new Set(log.filter((m) => m.delivered && t - m.at >= control.receiptDelayMs).map((m) => m.ref));
    res.json({ delivered: (req.body.refs as string[]).filter((r) => done.has(r)) });
  });
}
