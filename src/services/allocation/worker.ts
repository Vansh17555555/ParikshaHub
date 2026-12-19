import { sql } from 'drizzle-orm';
import { rows } from '../../shared/db';
import { every, startWorker } from '../../shared/service';
import { work } from '../../shared/queue';
import { reconcileSeats } from './run';

void startWorker('allocation', () => {
  work('allocation', 1, async () => { await reconcileSeats(); });
  // Safety net: a cancellation whose job was lost is still handled.
  every(5000, async () => {
    const [{ n }] = await rows<{ n: number }>(sql`SELECT count(*)::int AS n FROM allocations a JOIN centres c ON c.id = a.centre_id WHERE c.cancelled`);
    if (n) await reconcileSeats();
  });
});
