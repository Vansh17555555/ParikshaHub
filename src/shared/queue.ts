import { Queue, Worker, JobsOptions } from 'bullmq';
import { newRedis } from './redis';
import { cid, log, withTrace } from './trace';

const connection = () => newRedis();
const queues = new Map<string, Queue>();
export function queue(name: string): Queue {
  if (!queues.has(name)) queues.set(name, new Queue(name, { connection: connection() }));
  return queues.get(name)!;
}
export const QUEUES = ['allocation', 'cards-bulk', 'cards-urgent', 'ingest', 'score', 'refund', 'notify-sms', 'notify-whatsapp', 'notify-email', 'notify-dept', 'dead-letter'];

const defaults: JobsOptions = { attempts: 8, backoff: { type: 'exponential', delay: 500 }, removeOnComplete: true, removeOnFail: true };

/** Same jobId while a job is waiting = one job. Job ids must not contain ':'. */
export async function enqueue(name: string, items: { id: string; data: object }[], opts: JobsOptions = {}) {
  const c = cid();
  for (let i = 0; i < items.length; i += 1000)
    await queue(name).addBulk(items.slice(i, i + 1000).map((j) => ({
      name, data: { ...j.data, _cid: c }, opts: { ...defaults, ...opts, jobId: j.id.replace(/:/g, '_') },
    })));
}

/** Short locks: a killed worker's jobs are picked up again within seconds. Handlers must be idempotent. */
export function work<T>(name: string, concurrency: number, handler: (data: T) => Promise<void>, limiter?: { max: number; duration: number }) {
  const w = new Worker(name, (job) => withTrace(job.data._cid, () => handler(job.data as T)), {
    connection: connection(), concurrency, limiter, lockDuration: 10_000, stalledInterval: 5_000, maxStalledCount: 100,
  });
  w.on('failed', (job, err) => {
    log('job failed', { queue: name, job: job?.id, attempt: job?.attemptsMade, error: err.message });
    if (job && job.attemptsMade >= (job.opts.attempts ?? 1))
      queue('dead-letter').add(name, { queue: name, data: job.data, error: err.message }).catch(() => {});
  });
  w.on('error', (e) => log('worker error', { queue: name, error: e.message }));
  return w;
}
