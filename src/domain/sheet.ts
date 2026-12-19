import { decodePng, encodePng } from './png';
import type { Answers } from './scoring';

// Synthetic answer sheet: 7 rows of roll-number bubbles (0-9), then 150 rows of options A-D.
// A real scanner would also need deskewing and thresholds; that is out of scope.
const CELL = 6, DIGITS = 7, QUESTIONS = 150;
export const applicantId = (n: number) => `APP${String(n).padStart(DIGITS, '0')}`;

export function drawSheet(id: string, answers: Answers, opts: { smudged?: boolean } = {}) {
  const roll = id.slice(3);
  return encodePng(10 * CELL, (DIGITS + QUESTIONS) * CELL, (x, y) => {
    const col = Math.floor(x / CELL), row = Math.floor(y / CELL);
    const filled = row < DIGITS ? (opts.smudged && row === 0) || Number(roll[row]) === col : answers[row - DIGITS]?.includes(col);
    const inside = x % CELL > 0 && y % CELL > 0;
    return filled && inside ? 20 : 240;
  });
}

/** readable=false means a person must look. A damaged file throws. */
export function readSheet(png: Buffer): { readable: false; reason: string; answers: Answers } | { readable: true; applicantId: string; answers: Answers } {
  const img = decodePng(png);
  if (img.width !== 10 * CELL || img.height !== (DIGITS + QUESTIONS) * CELL) return { readable: false, reason: 'unexpected layout', answers: [] };
  const marked = (row: number, cols: number) =>
    Array.from({ length: cols }, (_, c) => c).filter((c) => img.pixel(c * CELL + CELL / 2, row * CELL + CELL / 2) < 128);
  const answers: Answers = Array.from({ length: QUESTIONS }, (_, q) => marked(DIGITS + q, 4));
  let roll = '';
  for (let r = 0; r < DIGITS; r++) {
    const m = marked(r, 10);
    if (m.length !== 1) return { readable: false, reason: 'roll number unreadable', answers };
    roll += m[0];
  }
  return { readable: true, applicantId: `APP${roll}`, answers };
}
