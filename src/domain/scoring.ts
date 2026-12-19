export interface QuestionKey { accept: number[]; dropped?: boolean }
export type Answers = number[][]; // per question, the options marked (0..3)

export function score(answers: Answers, key: QuestionKey[]) {
  let raw = 0, correct = 0, wrong = 0, blank = 0;
  const perQuestion = key.map((k, i) => {
    const marked = answers[i] ?? [];
    let m: number;
    if (k.dropped) { m = 1; correct++; }
    else if (!marked.length) { m = 0; blank++; }
    else if (marked.length === 1 && k.accept.includes(marked[0])) { m = 1; correct++; }
    else { m = -0.25; wrong++; } // two bubbles count as wrong
    raw += m;
    return m;
  });
  return { raw, correct, wrong, blank, perQuestion };
}

/** 2 decimals, half away from zero. Rounding happens once, at the end of the formula. */
export const round2 = (x: number) => (Math.sign(x) * Math.round(Math.abs(x) * 100 + 1e-9)) / 100 || 0;

export function stats(xs: number[]) {
  const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
  const sd = Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / xs.length); // population SD
  return { mean, sd };
}

/** (raw − shift mean) ÷ shift SD × overall SD + overall mean */
export function normalise<T extends { shift: number; raw: number }>(rows: T[]): (T & { normalised: number })[] {
  if (!rows.length) return [];
  const overall = stats(rows.map((r) => r.raw));
  const shifts = new Map<number, number[]>();
  for (const r of rows) (shifts.get(r.shift) ?? shifts.set(r.shift, []).get(r.shift)!).push(r.raw);
  const per = new Map([...shifts].map(([s, xs]) => [s, stats(xs)]));
  return rows.map((r) => {
    const s = per.get(r.shift)!;
    const n = s.sd === 0 ? overall.mean : ((r.raw - s.mean) / s.sd) * overall.sd + overall.mean;
    return { ...r, normalised: round2(n) };
  });
}

/** Merit: higher normalised, then fewer wrong, then born earlier; applicant id makes it total. */
export function rank<T extends { applicantId: string; normalised: number; wrong: number; dob: string }>(rows: T[]): (T & { rank: number })[] {
  return [...rows]
    .sort((a, b) => b.normalised - a.normalised || a.wrong - b.wrong || a.dob.localeCompare(b.dob) || a.applicantId.localeCompare(b.applicantId))
    .map((r, i) => ({ ...r, rank: i + 1 }));
}
