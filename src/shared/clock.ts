import { redis } from './redis';

// The system's time: real time plus an offset an admin can set. Deadlines and the
// publication minute use this, so tests never wait for real time.
const KEY = 'clock:offset';
let last = 0;

export async function now(): Promise<number> {
  try {
    last = Number((await redis().get(KEY)) ?? 0);
  } catch {
    // Redis down: keep the last known offset.
  }
  return Date.now() + last;
}
export const setTime = async (ms: number) => { await redis().set(KEY, String(ms - Date.now())); };
export const advance = async (ms: number) => { await redis().incrby(KEY, ms); };
export const resetClock = async () => { await redis().del(KEY); last = 0; };
