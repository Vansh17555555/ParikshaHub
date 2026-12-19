import React, { useState } from 'react';

const districts = Array.from({ length: 30 }, (_, i) => `Dist${String(i + 1).padStart(2, '0')}`);
type Show = (text: string) => void;

async function send(path: string, token: string | null, body: unknown, method = 'POST') {
  const r = await fetch(path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  const json = await r.json();
  if (!r.ok) throw new Error(`${r.status} ${json.error}`);
  return json;
}

/** Public application form. */
export function Apply({ onApplied }: { onApplied: (id: string) => void }) {
  const [f, setF] = useState({ name: '', dob: '2000-01-01', phone: '', email: '', p1: 'Dist01', p2: 'Dist02', p3: 'Dist03', needsGround: false, needsScribe: false, waiver: false });
  const [out, setOut] = useState('');
  const text = (k: 'name' | 'dob' | 'phone' | 'email', label: string, type = 'text') => (
    <label style={{ display: 'block' }}>{label} <input type={type} required value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></label>
  );
  const pick = (k: 'p1' | 'p2' | 'p3') => (
    <select value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })}>{districts.map((d) => <option key={d}>{d}</option>)}</select>
  );
  const tick = (k: 'needsGround' | 'needsScribe' | 'waiver', label: string) => (
    <label style={{ display: 'block' }}><input type="checkbox" checked={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.checked })} /> {label}</label>
  );
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const { p1, p2, p3, ...rest } = f;
    try {
      const { applicantId } = await send('/api/applications/applicants', null, { ...rest, prefs: [p1, p2, p3] });
      setOut(`Applied. Your roll number is ${applicantId}. Log in with it (demo password) and pay the fee.`);
      onApplied(applicantId);
    } catch (err: any) {
      setOut(err.message);
    }
  };
  return (
    <section>
      <h3>New applicant</h3>
      <p><strong>Demo system: do not enter real personal details.</strong></p>
      <form onSubmit={submit}>
        {text('name', 'Name')}{text('dob', 'Date of birth', 'date')}{text('phone', 'Phone')}{text('email', 'Email', 'email')}
        <div>District preferences: {pick('p1')}{pick('p2')}{pick('p3')}</div>
        {tick('needsGround', 'I need a ground-floor seat')}{tick('needsScribe', 'I need a scribe')}{tick('waiver', 'I am eligible for a fee waiver')}
        <button>Apply</button>
      </form>
      <p>{out}</p>
    </section>
  );
}

const letters = 'ABCD';
const sample = (shift: number) => Array.from({ length: 150 }, (_, i) => letters[(i * 7 + shift) % 4]).join('');

/** Controller: publish a provisional key, or a final key as changes to it. */
export function AnswerKeys({ token, show }: { token: string; show: Show }) {
  const [shifts, setShifts] = useState(['', '', '']);
  const [changes, setChanges] = useState('1:1=B; 1:4=drop');
  const run = async (body: () => unknown) => {
    try { show(JSON.stringify(await send('/api/scoring/keys', token, body()), null, 2)); } catch (e: any) { show(e.message); }
  };
  const provisional = () => ({
    kind: 'provisional',
    keys: Object.fromEntries(shifts.map((s, i) => {
      const clean = s.replace(/\s/g, '').toUpperCase();
      if (!/^[ABCD]{150}$/.test(clean)) throw new Error(`shift ${i + 1} needs exactly 150 letters A-D (has ${clean.length})`);
      return [i + 1, [...clean].map((c) => ({ accept: [letters.indexOf(c)] }))];
    })),
  });
  const final = () => ({
    kind: 'final',
    changes: changes.split(';').map((c) => c.trim()).filter(Boolean).map((c) => {
      const m = /^([123]):(\d+)=(drop|[ABCD](,[ABCD])*)$/i.exec(c);
      if (!m) throw new Error(`cannot read "${c}". Use shift:question=B, =A,C or =drop`);
      const at = { shift: Number(m[1]), question: Number(m[2]) };
      return m[3].toLowerCase() === 'drop' ? { ...at, dropped: true } : { ...at, accept: m[3].toUpperCase().split(',').map((x) => letters.indexOf(x)) };
    }),
  });
  return (
    <section>
      <h3>Answer keys</h3>
      {shifts.map((s, i) => (
        <textarea key={i} rows={2} style={{ width: '100%' }} placeholder={`Shift ${i + 1}: 150 letters A-D`} value={s}
          onChange={(e) => setShifts(shifts.map((x, j) => (j === i ? e.target.value : x)))} />
      ))}
      <button onClick={() => setShifts([sample(1), sample(2), sample(3)])}>Fill a sample key</button>
      <button onClick={() => run(provisional)}>Publish provisional key</button>
      <div>
        <input style={{ width: '60%' }} value={changes} onChange={(e) => setChanges(e.target.value)} />
        <button onClick={() => run(final)}>Publish final key with these changes</button>
      </div>
    </section>
  );
}

/** Scanning hub: the same resumable, chunked, content-addressed upload the simulator uses. */
export function SheetUpload({ token, show }: { token: string; show: Show }) {
  const [roll, setRoll] = useState('APP0000001');
  const [smudged, setSmudged] = useState(false);
  const auth = { authorization: `Bearer ${token}` };

  const upload = async (file: Blob, name: string) => {
    const bytes = await file.arrayBuffer();
    const sha = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((b) => b.toString(16).padStart(2, '0')).join('');
    const state = await send('/api/scanning/uploads', token, { sha256: sha, size: bytes.byteLength, chunkSize: 256, batchId: 'web' });
    if (state.duplicate) return `${name}: already received, not stored twice`;
    for (let n = 0; n * state.chunkSize < bytes.byteLength; n++) {
      if (state.received.includes(n)) continue;
      const r = await fetch(`/api/scanning/uploads/${sha}/chunks/${n}`, {
        method: 'PUT', headers: { ...auth, 'content-type': 'application/octet-stream' }, body: bytes.slice(n * state.chunkSize, (n + 1) * state.chunkSize),
      });
      if (!r.ok) throw new Error(`${name}: chunk ${n} failed; choose the file again to resume`);
    }
    await send(`/api/scanning/uploads/${sha}/complete`, token, {});
    return `${name}: uploaded`;
  };
  const uploadAll = async (files: { blob: Blob; name: string }[]) => {
    const done: string[] = [];
    try {
      for (const f of files) { done.push(await upload(f.blob, f.name)); show(done.join('\n')); }
    } catch (e: any) {
      show([...done, e.message].join('\n'));
    }
  };
  const sampleSheet = async () => {
    const r = await fetch(`/api/scanning/sample?roll=${roll}&smudged=${smudged}`, { headers: auth });
    if (!r.ok) return show(`${r.status} ${(await r.json()).error}`);
    await uploadAll([{ blob: await r.blob(), name: `sample sheet for ${roll}` }]);
  };
  return (
    <section>
      <h3>Upload answer sheets</h3>
      <input type="file" accept="image/png" multiple onChange={(e) => uploadAll([...(e.target.files ?? [])].map((f) => ({ blob: f, name: f.name })))} />
      <div>
        No image to hand? <input value={roll} onChange={(e) => setRoll(e.target.value)} />
        <label><input type="checkbox" checked={smudged} onChange={(e) => setSmudged(e.target.checked)} /> smudged roll number</label>
        <button onClick={sampleSheet}>Create and upload a sample sheet</button>
      </div>
    </section>
  );
}
