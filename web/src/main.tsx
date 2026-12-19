import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AnswerKeys, Apply, SheetUpload } from './forms';

type Session = { token: string; role: string; username: string };
type Action = { label: string; path: string; method?: string; body?: () => unknown; file?: boolean };

// Each role gets the buttons for its job. The screens are plain on purpose.
function actions(role: string, v: string): { title: string; needs?: string; items: Action[] }[] {
  const get = (label: string, path: string): Action => ({ label, path });
  const post = (label: string, path: string, body?: () => unknown): Action => ({ label, path, method: 'POST', body: body ?? (() => ({})) });
  const byRole: Record<string, { title: string; needs?: string; items: Action[] }[]> = {
    applicant: [
      { title: 'Application and fee', items: [get('My application', '/api/applications/applicants/me'), post('Pay exam fee', '/api/payments/pay', () => ({ purpose: 'exam_fee' })), get('My payments', '/api/payments/me'),
        { label: 'New photo', path: '/api/applications/applicants/me/photo', method: 'PUT', body: () => ({}) }] },
      { title: 'Admit card', items: [get('Card status', '/api/results/cards/me'), { label: 'Download PDF', path: '/api/results/cards/me/pdf', file: true }] },
      { title: 'Objections', needs: 'question number (1-150)', items: [post('File objection', '/api/scoring/objections', () => ({ question: Number(v) })),
        post('Pay objection fee', '/api/payments/pay', () => ({ purpose: v })), get('My objections', '/api/scoring/objections/me')] },
      { title: 'Result', items: [get('My result', '/api/results/me'), { label: 'My answer sheet', path: '/api/results/me/sheet', file: true }, get('My notifications', '/api/notifications/me')] },
    ],
    controller: [
      { title: 'Allocation and admit cards', items: [post('Run allocation', '/api/allocation/run'), get('Allocation status', '/api/allocation/status'), get('Verify determinism', '/api/allocation/verify'),
        post('Release admit cards', '/api/admitcards/release'), get('Card progress', '/api/admitcards/progress')] },
      { title: 'Scoring and publication', needs: 'normVersion, then a reason for a correction', items: [get('Scoring status', '/api/scoring/status'), post('Normalise', '/api/scoring/normalise'),
        post('Publish now', '/api/results/publications', () => ({ normVersion: Number(v.split(' ')[0]), reason: v.split(' ').slice(1).join(' ') })), get('Publications', '/api/results/publications')] },
    ],
    centre: [{ title: 'Centres', needs: 'centre id', items: [get('List centres', '/api/allocation/centres'), post('Cancel this centre', `/api/allocation/centres/${v}/cancel`), get('Card progress', '/api/admitcards/progress')] }],
    examiner: [{ title: 'Review queue', needs: 'sheetId applicantId', items: [get('Sheets to review', '/api/scanning/review'),
      post('Accept', `/api/scanning/review/${v.split(' ')[0]}`, () => ({ action: 'accept', applicantId: v.split(' ')[1] })),
      post('Discard', `/api/scanning/review/${v.split(' ')[0]}`, () => ({ action: 'discard' })), { label: 'View image', path: `/api/scanning/review/${v.split(' ')[0]}/image`, file: true }, get('Alerts', '/api/notifications/alerts')] }],
    hub: [{ title: 'Scanning hub', items: [get('Alerts about my uploads', '/api/notifications/alerts')] }],
    department: [{ title: 'Selections', items: [get('Selected candidates', '/api/results/department'), get('Change feed', '/api/notifications/feed?cursor=0')] }],
    admin: [{ title: 'Operations', needs: 'correlation id or minutes to advance', items: [get('Queues', '/admin/queues'), get('Trace this id', `/admin/trace/${v}`),
      post('Advance clock (minutes)', '/admin/clock', () => ({ advanceMs: Number(v) * 60000 })), post('Reset clock', '/admin/clock', () => ({ reset: true }))] }],
  };
  return byRole[role] ?? [];
}

function Verify({ token }: { token: string }) {
  const [out, setOut] = useState('checking…');
  React.useEffect(() => { fetch(`/api/results/verify/${encodeURIComponent(token)}`).then((r) => r.json()).then((j) => setOut(JSON.stringify(j, null, 2))); }, [token]);
  return <><h1>Admit card check</h1><pre>{out}</pre></>;
}

function App() {
  const [s, setS] = useState<Session | null>(null);
  const [username, setUsername] = useState('controller');
  const [password, setPassword] = useState('');
  const [value, setValue] = useState('');
  const [out, setOut] = useState('');
  const qr = location.pathname === '/verify' && new URLSearchParams(location.search).get('t');
  if (qr) return <Verify token={qr} />;

  const login = async (e: React.FormEvent) => {
    e.preventDefault();
    const r = await fetch('/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, password }) });
    const j = await r.json();
    r.ok ? (setS(j), setOut('')) : setOut(j.error);
  };
  const run = async (a: Action) => {
    const r = await fetch(a.path, {
      method: a.method ?? 'GET', headers: { authorization: `Bearer ${s!.token}`, 'content-type': 'application/json' },
      body: a.body ? JSON.stringify(a.body()) : undefined,
    });
    if (a.file && r.ok) return void window.open(URL.createObjectURL(await r.blob()));
    const text = await r.text();
    const trace = r.headers.get('x-correlation-id');
    try { setOut(`${r.status}  trace ${trace}\n${JSON.stringify(JSON.parse(text), null, 2)}`); } catch { setOut(`${r.status} ${text}`); }
  };

  if (!s) return (
    <>
    <form onSubmit={login}>
      <h1>ParikshaHub</h1>
      <p>Saptagiri State Recruitment Board (fictional). Demo logins are in the README.</p>
      <input value={username} onChange={(e) => setUsername(e.target.value)} placeholder="username" />
      <input value={password} onChange={(e) => setPassword(e.target.value)} type="password" placeholder="password" />
      <button>Log in</button>
      <pre>{out}</pre>
    </form>
    <Apply onApplied={(id) => setUsername(id)} />
    </>
  );
  return (
    <>
      <h1>ParikshaHub</h1>
      <p>{s.username} ({s.role}) <button onClick={() => { setS(null); setOut(''); }}>Log out</button></p>
      {actions(s.role, value).map((g) => (
        <section key={g.title}>
          <h3>{g.title}</h3>
          {g.needs && <input value={value} onChange={(e) => setValue(e.target.value)} placeholder={g.needs} />}
          {g.items.map((a) => <button key={a.label} onClick={() => run(a)}>{a.label}</button>)}
        </section>
      ))}
      {s.role === 'controller' && <AnswerKeys token={s.token} show={setOut} />}
      {s.role === 'hub' && <SheetUpload token={s.token} show={setOut} />}
      <pre>{out}</pre>
    </>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
