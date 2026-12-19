import { listen, call } from '../shared/http';
import { env } from '../shared/config';
import { now } from '../shared/clock';
import { every } from '../shared/service';
import { log } from '../shared/trace';
import { simulator } from './base';

interface Order { orderId: string; amount: number; applicantId: string; purpose: string; status: string }
const orders = new Map<string, Order>();
const refunds = new Map<string, { key: string; orderId: string; amount: number; requests: number }>();
let due: { at: number; orderId: string }[] = [];

const { a, control } = simulator({
  timeoutMs: 0, // delay before answering /pay (the caller gives up after 2 s)
  callbackDelaysMs: [0], // when, in system time, callbacks are sent; two entries = sent twice
  refundTimeoutRate: 0, // fraction of refunds that are applied but answered too late
  failRate: 0,
}, () => { orders.clear(); refunds.clear(); due = []; });

const payments = env('PAYMENTS_URL', 'http://payments:3000');

a.post('/pay', async (req, res) => {
  const { orderId, amount, applicantId, purpose } = req.body;
  if (!orders.has(orderId)) { // the order id is the gateway's idempotency key
    orders.set(orderId, { orderId, amount, applicantId, purpose, status: Math.random() < control.failRate ? 'FAILED' : 'SUCCESS' });
    const t = await now();
    for (const d of control.callbackDelaysMs) due.push({ at: t + d, orderId });
  }
  setTimeout(() => res.json({ orderId, status: 'PENDING' }), control.timeoutMs);
});
a.get('/status/:id', (req, res) => { res.json({ status: orders.get(req.params.id)?.status ?? 'NOT_FOUND' }); });
a.post('/refund', (req, res) => {
  const { key, orderId, amount } = req.body;
  const r = refunds.get(key) ?? { key, orderId, amount, requests: 0 };
  r.requests++;
  refunds.set(key, r);
  const late = r.requests === 1 && Math.random() < control.refundTimeoutRate;
  setTimeout(() => res.json({ refunded: true }), late ? 5000 : 0);
});
a.get('/audit', (_req, res) => { res.json({ orders: [...orders.values()], refunds: [...refunds.values()], pendingCallbacks: due.length }); });
listen(a);

every(100, async () => {
  const t = await now();
  const ready = due.filter((d) => d.at <= t).slice(0, 100);
  due = due.filter((d) => !ready.includes(d));
  await Promise.all(ready.map((d) => call(`${payments}/callback`, { body: { orderId: d.orderId, status: orders.get(d.orderId)?.status } })
    .catch((e) => { log('callback failed', { error: e.message }); due.push({ at: t + 2000, orderId: d.orderId }); })));
});
