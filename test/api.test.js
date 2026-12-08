import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';
import { addDays } from '../src/util.js';

process.env.NUDGEPAY_TODAY = '2026-06-15';
const TODAY = '2026-06-15';
let server, base, db;

before(async () => {
  db = openDb(':memory:');
  server = createServer(createApp(db, { publicDir: new URL('../public', import.meta.url).pathname }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

/** tiny cookie-aware client */
function client() {
  let cookie = '';
  const call = async (method, path, body, headers = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: { ...(method !== 'GET' ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { cookie } : {}), ...headers },
      body: method !== 'GET' ? JSON.stringify(body ?? {}) : undefined,
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0].endsWith('=') ? '' : set.split(';')[0];
    const type = res.headers.get('content-type') || '';
    const data = type.includes('json') ? await res.json() : await res.text();
    return { status: res.status, data, res };
  };
  return { call, get: (p) => call('GET', p), post: (p, b) => call('POST', p, b), put: (p, b) => call('PUT', p, b), del: (p, b) => call('DELETE', p, b), patch: (p, b) => call('PATCH', p, b) };
}
let n = 0;
async function signedUp(extra = {}) {
  const c = client();
  const r = await c.post('/api/auth/signup', { email: `user${++n}@example.com`, password: 'correct horse', name: 'Sam Smith', business: 'Sam Studio', ...extra });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return c;
}
const inv = (over = {}) => ({ new_client: { name: 'Acme Pty', email: 'ap@acme.test' }, amount_cents: 100000, issue_date: addDays(TODAY, -30), due_date: addDays(TODAY, -10), ...over });

test('signup, session cookie, me, logout, login', async () => {
  const c = client();
  const bad = await c.post('/api/auth/signup', { email: 'nope', password: 'longenough', name: 'X' });
  assert.equal(bad.status, 400);
  const weak = await c.post('/api/auth/signup', { email: 'a@b.co', password: 'short', name: 'X' });
  assert.equal(weak.status, 400);

  const r = await c.post('/api/auth/signup', { email: 'Sam@Example.com', password: 'correct horse', name: 'Sam' });
  assert.equal(r.status, 201);
  const cookie = r.res.headers.get('set-cookie');
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Lax/);
  assert.equal((await c.get('/api/me')).data.user.email, 'sam@example.com');

  const dupe = await client().post('/api/auth/signup', { email: 'sam@example.com', password: 'correct horse', name: 'Sam' });
  assert.equal(dupe.status, 409);

  await c.post('/api/auth/logout');
  assert.equal((await c.get('/api/me')).status, 401);

  const wrong = await c.post('/api/auth/login', { email: 'sam@example.com', password: 'wrong password' });
  assert.equal(wrong.status, 401);
  const ok = await c.post('/api/auth/login', { email: 'SAM@example.com', password: 'correct horse' });
  assert.equal(ok.status, 200);
  assert.equal((await c.get('/api/me')).status, 200);
});

test('login is rate limited after repeated failures', async () => {
  await signedUp({ email: 'limit@example.com' });
  const c = client();
  let last;
  for (let i = 0; i < 12; i++) last = await c.post('/api/auth/login', { email: 'limit@example.com', password: 'bad-guess-' + i });
  assert.equal(last.status, 429);
});

test('API requires auth and JSON content-type for writes', async () => {
  const anon = client();
  assert.equal((await anon.get('/api/invoices')).status, 401);
  assert.equal((await anon.get('/api/dashboard')).status, 401);
  const res = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'email=a&password=b' });
  assert.equal(res.status, 415);
  const cross = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' }, body: '{}' });
  assert.equal(cross.status, 403);
});

test('invoice lifecycle: create (with new client), derived status, paid, reopen, delete', async () => {
  const c = await signedUp();
  const created = await c.post('/api/invoices', inv({ late_fee_pct: 3, description: 'Build' }));
  assert.equal(created.status, 201);
  const i = created.data.invoice;
  assert.equal(i.status, 'overdue');
  assert.equal(i.days_overdue, 10);
  assert.equal(i.late_fee_cents, 1000); // 100000 * 3% * 10/30
  assert.equal(i.total_due_cents, 101000);
  assert.equal(i.suggested_tone, 'firm');
  assert.match(i.number, /^INV-\d{4}$/);

  const upcoming = await c.post('/api/invoices', inv({ client_id: i.client_id, new_client: undefined, due_date: addDays(TODAY, 20), issue_date: TODAY }));
  assert.equal(upcoming.data.invoice.status, 'upcoming');

  const paid = await c.post(`/api/invoices/${i.id}/paid`, {});
  assert.equal(paid.data.invoice.status, 'paid');
  assert.equal(paid.data.invoice.paid_date, TODAY);
  assert.equal((await c.post(`/api/invoices/${i.id}/reopen`)).data.invoice.status, 'overdue');

  const edit = await c.put(`/api/invoices/${i.id}`, { ...inv({ client_id: i.client_id, new_client: undefined, amount_cents: 250000 }), number: i.number });
  assert.equal(edit.data.invoice.amount_cents, 250000);

  assert.equal((await c.del(`/api/invoices/${i.id}`)).status, 200);
  assert.equal((await c.get('/api/invoices')).data.invoices.length, 1);
});

test('validation: amounts, dates, duplicate numbers', async () => {
  const c = await signedUp();
  assert.equal((await c.post('/api/invoices', inv({ amount_cents: 0 }))).status, 400);
  assert.equal((await c.post('/api/invoices', inv({ amount_cents: 12.5 }))).status, 400);
  assert.equal((await c.post('/api/invoices', inv({ due_date: '2026-02-30' }))).status, 400);
  assert.equal((await c.post('/api/invoices', inv({ due_date: addDays(TODAY, -90) }))).status, 400); // due before issue
  assert.equal((await c.post('/api/invoices', { ...inv(), new_client: undefined })).status, 400); // no client
  assert.equal((await c.post('/api/invoices', inv({ number: 'X-1' }))).status, 201);
  assert.equal((await c.post('/api/invoices', inv({ number: 'X-1' }))).status, 409);
});

test('users cannot see or touch each other\'s data', async () => {
  const a = await signedUp();
  const b = await signedUp();
  const made = (await a.post('/api/invoices', inv())).data.invoice;
  assert.equal((await b.get('/api/invoices')).data.invoices.length, 0);
  assert.equal((await b.del(`/api/invoices/${made.id}`)).status, 404);
  assert.equal((await b.post(`/api/invoices/${made.id}/paid`)).status, 404);
  assert.equal((await b.get(`/api/invoices/${made.id}/reminder`)).status, 404);
  assert.equal((await b.put(`/api/clients/${made.client_id}`, { name: 'hijack' })).status, 404);
  assert.equal((await b.post('/api/invoices', inv({ client_id: made.client_id, new_client: undefined }))).status, 404);
});

test('reminders escalate by lateness, include late fees, and are logged', async () => {
  const c = await signedUp({ business: 'Sam Studio' });
  await c.patch('/api/me', { name: 'Sam Smith', business: 'Sam Studio', currency: 'AUD', late_fee_pct: 2, payment_instructions: 'BSB 000-000\nAcc 12345678' });
  const mk = async (daysLate) => (await c.post('/api/invoices', inv({ due_date: addDays(TODAY, -daysLate), issue_date: addDays(TODAY, -daysLate - 14), late_fee_pct: 2 }))).data.invoice;
  const expect = { 3: 'friendly', 12: 'firm', 40: 'final' };
  for (const [d, tone] of Object.entries(expect)) {
    const i = await mk(Number(d));
    const r = (await c.get(`/api/invoices/${i.id}/reminder`)).data;
    assert.equal(r.tone, tone, `${d} days late`);
    assert.equal(r.to, 'ap@acme.test');
    assert.match(r.body, /BSB 000-000/);
    assert.match(r.body, /\/p\/[0-9a-f]{32}/);
    if (tone !== 'friendly') assert.match(r.body, /late fee/i);
    if (tone === 'final') assert.match(r.subject, /FINAL NOTICE/);
  }
  const i = await mk(5);
  const override = (await c.get(`/api/invoices/${i.id}/reminder?tone=final`)).data;
  assert.equal(override.tone, 'final');
  const sent = await c.post(`/api/invoices/${i.id}/reminders`, { tone: 'friendly', subject: override.subject, body: override.body });
  assert.equal(sent.data.invoice.reminders_count, 1);
  assert.equal((await c.post(`/api/invoices/${i.id}/reminders`, { tone: 'rude', subject: 's', body: 'b' })).status, 400);
});

test('client reliability score + chase list + forecast', async () => {
  const c = await signedUp();
  // reliable client: pays on time twice
  const good = (await c.post('/api/clients', { name: 'Good Co', email: 'g@x.test' })).data.client;
  const bad = (await c.post('/api/clients', { name: 'Slow Co', email: 's@x.test' })).data.client;
  const paidInv = async (client, issueAgo, terms, lateBy) => {
    const issue = addDays(TODAY, -issueAgo), due = addDays(issue, terms);
    const r = await c.post('/api/invoices', { client_id: client.id, amount_cents: 50000, issue_date: issue, due_date: due });
    await c.post(`/api/invoices/${r.data.invoice.id}/paid`, { paid_date: addDays(due, lateBy) });
  };
  await paidInv(good, 100, 14, 0);
  await paidInv(good, 80, 14, -2);
  await paidInv(bad, 100, 14, 30);
  await paidInv(bad, 70, 14, 40);

  const clients = (await c.get('/api/clients')).data.clients;
  const g = clients.find((x) => x.name === 'Good Co'), s = clients.find((x) => x.name === 'Slow Co');
  assert.equal(g.score, 100);
  assert.equal(g.score_label, 'great');
  assert.ok(s.score < 40, `slow score ${s.score}`);
  assert.equal(s.score_label, 'risky');

  const big = (await c.post('/api/invoices', { client_id: bad.id, amount_cents: 900000, issue_date: addDays(TODAY, -20), due_date: addDays(TODAY, -5) })).data.invoice;
  const small = (await c.post('/api/invoices', { client_id: good.id, amount_cents: 10000, issue_date: addDays(TODAY, -20), due_date: addDays(TODAY, -5) })).data.invoice;
  await c.post(`/api/invoices/${small.id}/reminders`, { tone: 'friendly', subject: 's', body: 'b' });

  const d = (await c.get('/api/dashboard')).data;
  assert.equal(d.overdue_count, 2);
  assert.equal(d.outstanding_cents, 910000);
  assert.equal(d.chase[0].id, big.id); // biggest money first
  assert.ok(!d.chase.some((x) => x.id === small.id), 'recently nudged invoice is skipped');
  assert.equal(d.forecast.weeks.length, 8);
  const total = d.forecast.weeks.reduce((t, w) => t + w.cents, 0) + d.forecast.later.cents;
  assert.equal(total, d.outstanding_cents); // every open dollar is placed somewhere
  assert.equal(d.on_time_rate, 50);
});

test('public pay page: token view, escaping, "I\'ve paid" claim, owner confirms', async () => {
  const c = await signedUp({ name: 'Eve <script>', business: 'Eve & Co' });
  const i = (await c.post('/api/invoices', inv({ new_client: { name: '<img src=x onerror=alert(1)>', email: '' }, description: '"quoted" <b>' }))).data.invoice;
  const page = await client().get(`/p/${i.public_token}`);
  assert.equal(page.status, 200);
  assert.ok(!page.data.includes('<img src=x'), 'client name escaped');
  assert.ok(!page.data.includes('<script>'), 'owner name escaped');
  assert.match(page.data, /&lt;img src=x/);
  assert.equal((await client().get('/p/doesnotexist')).status, 404);

  assert.equal((await client().post(`/api/public/${i.public_token}/claim`)).status, 200);
  const after = (await c.get('/api/invoices')).data.invoices[0];
  assert.equal(after.client_claims_paid, true);
  assert.equal(after.status, 'overdue'); // owner must still confirm
  const dash = (await c.get('/api/dashboard')).data;
  assert.equal(dash.claimed, 1);
  assert.equal(dash.chase.length, 0); // no nagging someone who says they've paid
  assert.equal((await c.post(`/api/invoices/${i.id}/paid`)).data.invoice.status, 'paid');
});

test('CSV import (quotes, errors, new clients) and export (formula-safe)', async () => {
  const c = await signedUp();
  const csv = [
    'client,client_email,number,description,amount,issue_date,due_date,paid_date',
    'Acme,ap@acme.test,A-1,"Design, phase 1","$1,200.50",2026-05-01,2026-05-15,',
    'Acme,,A-2,Retainer,300,2026-05-01,2026-05-31,2026-06-01',
    'Zed,,Z-1,=HYPERLINK("http://evil"),50,2026-05-01,2026-05-10,',
    ',,B-1,No client,10,2026-05-01,2026-05-10,',
    'Acme,,B-2,Bad date,10,2026-05-01,31/05/2026,',
  ].join('\n');
  const r = (await c.post('/api/import', { csv })).data;
  assert.equal(r.imported, 3);
  assert.equal(r.skipped, 2);
  const list = (await c.get('/api/invoices')).data.invoices;
  assert.equal(list.find((x) => x.number === 'A-1').amount_cents, 120050);
  assert.equal((await c.get('/api/clients')).data.clients.length, 2);
  assert.equal((await c.post('/api/import', { csv: 'foo,bar\n1,2' })).status, 400);

  const out = await c.get('/api/export.csv');
  assert.equal(out.status, 200);
  assert.match(out.data, /"Design, phase 1"/);
  assert.match(out.data, /'=HYPERLINK/); // neutralised
});

test('demo data seeds an empty account only', async () => {
  const c = await signedUp();
  assert.equal((await c.post('/api/demo')).status, 201);
  assert.equal((await c.post('/api/demo')).status, 409);
  const d = (await c.get('/api/dashboard')).data;
  assert.ok(d.overdue_count >= 3);
  assert.ok(d.chase.length >= 3);
  const clients = (await c.get('/api/clients')).data.clients;
  assert.ok(clients.some((x) => x.score_label === 'great'));
  assert.ok(clients.some((x) => x.score_label === 'risky'));
});

test('client deletion blocked while invoices exist; settings + password change + account deletion', async () => {
  const c = await signedUp({ email: 'settings@example.com' });
  const i = (await c.post('/api/invoices', inv())).data.invoice;
  assert.equal((await c.del(`/api/clients/${i.client_id}`)).status, 409);
  await c.del(`/api/invoices/${i.id}`);
  assert.equal((await c.del(`/api/clients/${i.client_id}`)).status, 200);

  const p = await c.patch('/api/me', { name: 'New Name', business: 'B', currency: 'USD', late_fee_pct: 1.5, payment_instructions: 'PayID x' });
  assert.equal(p.data.user.currency, 'USD');
  assert.equal((await c.patch('/api/me', { name: 'N', late_fee_pct: 500 })).status, 400);

  assert.equal((await c.post('/api/me/password', { current: 'wrong', next: 'another long one' })).status, 403);
  assert.equal((await c.post('/api/me/password', { current: 'correct horse', next: 'another long one' })).status, 200);
  assert.equal((await c.get('/api/me')).status, 200);
  assert.equal((await client().post('/api/auth/login', { email: 'settings@example.com', password: 'correct horse' })).status, 401);

  assert.equal((await c.del('/api/me', { password: 'nope' })).status, 403);
  assert.equal((await c.del('/api/me', { password: 'another long one' })).status, 200);
  assert.equal((await c.get('/api/me')).status, 401);
});

test('static serving: index served, path traversal blocked', async () => {
  assert.equal((await fetch(base + '/')).status, 200);
  assert.equal((await fetch(base + '/app')).status, 200);
  assert.equal((await fetch(base + '/landing.css')).status, 200);
  const trav = await fetch(base + '/..%2f..%2fpackage.json');
  assert.equal(trav.status, 404);
  const trav2 = await fetch(base + '/%2e%2e/package.json');
  assert.equal(trav2.status, 404);
});

test('admin: guarded endpoints, stats, user list, promote/demote, delete, last-admin protection', async () => {
  const admin = await signedUp({ email: 'boss@example.com' });
  const member = await signedUp({ email: 'member@example.com' });
  const memberId = (await member.get('/api/me')).data.user.id;
  const adminId = (await admin.get('/api/me')).data.user.id;
  db.prepare('UPDATE users SET is_admin = 1 WHERE id = ?').run(adminId);

  // regular users and anonymous visitors are shut out
  assert.equal((await member.get('/api/admin/users')).status, 403);
  assert.equal((await member.get('/api/admin/stats')).status, 403);
  assert.equal((await member.del(`/api/admin/users/${adminId}`)).status, 403);
  assert.equal((await member.post(`/api/admin/users/${memberId}/admin`, { is_admin: true })).status, 403);
  assert.equal((await client().get('/api/admin/users')).status, 401);
  assert.equal((await member.get('/api/me')).data.user.is_admin, false);
  assert.equal((await admin.get('/api/me')).data.user.is_admin, true);

  await member.post('/api/invoices', inv());
  const stats = (await admin.get('/api/admin/stats')).data;
  assert.ok(stats.users >= 2 && stats.invoices >= 1 && stats.tracked_cents >= 100000);
  const users = (await admin.get('/api/admin/users')).data.users;
  const row = users.find((u) => u.id === memberId);
  assert.equal(row.invoice_count, 1);
  assert.equal(row.email, 'member@example.com');
  assert.ok(!('pw' in row), 'password hash never leaves the server');

  // promote then demote
  assert.equal((await admin.post(`/api/admin/users/${memberId}/admin`, { is_admin: true })).status, 200);
  assert.equal((await member.get('/api/admin/stats')).status, 200);
  assert.equal((await admin.post(`/api/admin/users/${memberId}/admin`, { is_admin: false })).status, 200);

  // cannot delete yourself via admin; cannot remove the last admin
  assert.equal((await admin.del(`/api/admin/users/${adminId}`)).status, 400);
  db.prepare('UPDATE users SET is_admin = 0 WHERE is_admin = 1 AND id != ?').run(adminId);
  assert.equal((await admin.post(`/api/admin/users/${adminId}/admin`, { is_admin: false })).status, 409);
  assert.equal((await admin.del('/api/me', { password: 'correct horse' })).status, 409);

  // deleting a user who owns invoices + clients works and removes everything
  assert.equal((await admin.del(`/api/admin/users/${memberId}`)).status, 200);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM invoices WHERE user_id = ?').get(memberId).n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM clients WHERE user_id = ?').get(memberId).n, 0);
  assert.equal((await member.get('/api/me')).status, 401);
  assert.equal((await admin.del('/api/admin/users/99999')).status, 404);
});

test('a normal user deleting their account with invoices and clients works', async () => {
  const c = await signedUp({ email: 'bye@example.com' });
  await c.post('/api/invoices', inv());
  assert.equal((await c.del('/api/me', { password: 'correct horse' })).status, 200);
});

test('ensureAdmin creates, then promotes and resets password', async () => {
  const { ensureAdmin } = await import('../src/admin.js');
  assert.equal(ensureAdmin(db, 'root@example.com', 'a-long-password').created, true);
  const c = client();
  assert.equal((await c.post('/api/auth/login', { email: 'root@example.com', password: 'a-long-password' })).data.user.is_admin, true);
  assert.equal(ensureAdmin(db, 'root@example.com', 'another-password').created, false);
  assert.equal((await client().post('/api/auth/login', { email: 'root@example.com', password: 'a-long-password' })).status, 401);
  assert.throws(() => ensureAdmin(db, 'root@example.com', 'short'));
});
