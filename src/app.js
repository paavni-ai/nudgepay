import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { tx } from './db.js';
import {
  COOKIE, cookieHeader, createLimiter, createSession, destroySession, fakeVerify, getSessionUser,
  hashPassword, parseCookies, validateEmail, validatePassword, verifyPassword,
} from './auth.js';
import { HttpError, addDays, formatDate, formatMoney, isValidDate, today } from './util.js';
import { clientStats, dashboard, decorate, listInvoices, scoreLabel } from './insights.js';
import { TONES, buildReminder } from './reminders.js';
import { parseCsv, toCsv } from './csv.js';
import { seedDemo } from './demo.js';

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json',
};
const CURRENCIES = ['AUD', 'USD', 'GBP', 'EUR', 'NZD', 'CAD', 'INR', 'SGD'];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---- input helpers ------------------------------------------------------------
const str = (v, max, { required = false, label = 'Field' } = {}) => {
  const s = typeof v === 'string' ? v.trim() : '';
  if (required && !s) throw new HttpError(400, `${label} is required.`);
  if (s.length > max) throw new HttpError(400, `${label} is too long (max ${max} characters).`);
  return s;
};
const optEmail = (v) => {
  const s = str(v, 200, { label: 'Email' });
  return s ? validateEmail(s) : '';
};
const pct = (v, label = 'Late fee') => {
  const n = v === undefined || v === null || v === '' ? 0 : Number(v);
  if (!Number.isFinite(n) || n < 0 || n > 100) throw new HttpError(400, `${label} must be between 0 and 100.`);
  return Math.round(n * 100) / 100;
};
const cents = (v) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0 || n > 1e11) throw new HttpError(400, 'Amount must be greater than zero.');
  return n;
};
const date = (v, label) => {
  if (!isValidDate(v)) throw new HttpError(400, `${label} must be a valid date (YYYY-MM-DD).`);
  return v;
};
const id = (v) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new HttpError(404, 'Not found.');
  return n;
};
const newToken = () => randomBytes(16).toString('hex');

export function createApp(db, { publicDir = resolve('public') } = {}) {
  const routes = [];
  const route = (method, path, handler, { auth = true } = {}) => {
    const keys = [];
    const re = new RegExp('^' + path.replace(/:(\w+)/g, (_, k) => (keys.push(k), '([^/]+)')) + '/?$');
    routes.push({ method, re, keys, handler, auth });
  };
  const authLimiter = createLimiter(10, 15 * 60 * 1000);
  const signupLimiter = createLimiter(20, 60 * 60 * 1000);

  const own = (table, userId, rowId) => {
    const row = db.prepare(`SELECT * FROM ${table} WHERE id = ? AND user_id = ?`).get(id(rowId), userId);
    if (!row) throw new HttpError(404, 'Not found.');
    return row;
  };
  const baseUrl = (req) => {
    const proto = req.headers['x-forwarded-proto'] || (req.socket.encrypted ? 'https' : 'http');
    return `${proto}://${req.headers.host}`;
  };
  const decorated = (userId, invId) => {
    const r = listInvoices(db, userId).find((i) => i.id === invId);
    if (!r) throw new HttpError(404, 'Not found.');
    return r;
  };
  const publicUser = (u) => ({
    id: u.id, email: u.email, name: u.name, business: u.business, currency: u.currency,
    late_fee_pct: u.late_fee_pct, payment_instructions: u.payment_instructions, is_admin: !!u.is_admin,
  });
  const startSession = (ctx, userId) => {
    const s = createSession(db, userId);
    ctx.setCookie = cookieHeader(s.token, s.maxAge, ctx.secure);
  };

  // ======================= auth =======================
  route('POST', '/api/auth/signup', (ctx) => {
    signupLimiter.check(ctx.ip);
    const email = validateEmail(ctx.body.email);
    validatePassword(ctx.body.password);
    const name = str(ctx.body.name, 100, { required: true, label: 'Name' });
    const business = str(ctx.body.business, 120, { label: 'Business name' });
    if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) throw new HttpError(409, 'An account with that email already exists. Try logging in.');
    const r = db.prepare('INSERT INTO users (email, name, business, pw) VALUES (?, ?, ?, ?)').run(email, name, business, hashPassword(ctx.body.password));
    startSession(ctx, Number(r.lastInsertRowid));
    ctx.status = 201;
    return { user: publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(r.lastInsertRowid)) };
  }, { auth: false });

  route('POST', '/api/auth/login', (ctx) => {
    const email = String(ctx.body.email || '').trim().toLowerCase();
    const password = String(ctx.body.password || '');
    const key = `${ctx.ip}|${email}`;
    authLimiter.check(key);
    const u = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
    if (!u) { fakeVerify(password); throw new HttpError(401, 'Incorrect email or password.'); }
    if (!verifyPassword(password, u.pw)) throw new HttpError(401, 'Incorrect email or password.');
    authLimiter.reset(key);
    startSession(ctx, u.id);
    return { user: publicUser(u) };
  }, { auth: false });

  route('POST', '/api/auth/logout', (ctx) => {
    destroySession(db, ctx.token);
    ctx.setCookie = cookieHeader('', 0, ctx.secure);
    return { ok: true };
  }, { auth: false });

  route('GET', '/api/me', (ctx) => ({ user: publicUser(ctx.user) }));

  route('PATCH', '/api/me', (ctx) => {
    const b = ctx.body;
    const currency = CURRENCIES.includes(b.currency) ? b.currency : ctx.user.currency;
    db.prepare('UPDATE users SET name = ?, business = ?, currency = ?, late_fee_pct = ?, payment_instructions = ? WHERE id = ?').run(
      str(b.name, 100, { required: true, label: 'Name' }), str(b.business, 120, { label: 'Business name' }), currency,
      pct(b.late_fee_pct), str(b.payment_instructions, 1000, { label: 'Payment instructions' }), ctx.user.id);
    return { user: publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(ctx.user.id)) };
  });

  route('POST', '/api/me/password', (ctx) => {
    const u = db.prepare('SELECT * FROM users WHERE id = ?').get(ctx.user.id);
    if (!verifyPassword(String(ctx.body.current || ''), u.pw)) throw new HttpError(403, 'Current password is incorrect.');
    validatePassword(ctx.body.next);
    db.prepare('UPDATE users SET pw = ? WHERE id = ?').run(hashPassword(ctx.body.next), u.id);
    // sign out everywhere else, keep this session
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(u.id);
    startSession(ctx, u.id);
    return { ok: true };
  });

  route('DELETE', '/api/me', (ctx) => {
    const u = db.prepare('SELECT * FROM users WHERE id = ?').get(ctx.user.id);
    if (!verifyPassword(String(ctx.body.password || ''), u.pw)) throw new HttpError(403, 'Password is incorrect.');
    if (u.is_admin && adminCount() <= 1) throw new HttpError(409, 'You are the only admin. Make someone else an admin first.');
    removeUser(u.id);
    ctx.setCookie = cookieHeader('', 0, ctx.secure);
    return { ok: true };
  });

  // ======================= admin =======================
  const adminCount = () => db.prepare('SELECT COUNT(*) AS n FROM users WHERE is_admin = 1').get().n;
  // invoices must go before clients (invoices.client_id is RESTRICT), the rest cascades from the user row
  const removeUser = (userId) => tx(db, () => {
    db.prepare('DELETE FROM invoices WHERE user_id = ?').run(userId);
    db.prepare('DELETE FROM users WHERE id = ?').run(userId);
  });
  const adminOnly = (ctx) => { if (!ctx.user.is_admin) throw new HttpError(403, 'Admins only.'); };

  route('GET', '/api/admin/stats', (ctx) => {
    adminOnly(ctx);
    const one = (sql) => db.prepare(sql).get();
    return {
      users: one('SELECT COUNT(*) AS n FROM users').n,
      admins: adminCount(),
      new_users_7d: one("SELECT COUNT(*) AS n FROM users WHERE created_at >= datetime('now', '-7 days')").n,
      clients: one('SELECT COUNT(*) AS n FROM clients').n,
      invoices: one('SELECT COUNT(*) AS n FROM invoices').n,
      reminders: one('SELECT COUNT(*) AS n FROM reminders').n,
      tracked_cents: one('SELECT COALESCE(SUM(amount_cents), 0) AS n FROM invoices').n,
      outstanding_cents: one('SELECT COALESCE(SUM(amount_cents), 0) AS n FROM invoices WHERE paid_date IS NULL').n,
      collected_cents: one('SELECT COALESCE(SUM(amount_cents), 0) AS n FROM invoices WHERE paid_date IS NOT NULL').n,
    };
  });

  route('GET', '/api/admin/users', (ctx) => {
    adminOnly(ctx);
    return {
      users: db.prepare(`
        SELECT u.id, u.email, u.name, u.business, u.is_admin, u.created_at,
          (SELECT COUNT(*) FROM invoices i WHERE i.user_id = u.id) AS invoice_count,
          (SELECT COUNT(*) FROM clients c WHERE c.user_id = u.id) AS client_count,
          (SELECT COALESCE(SUM(amount_cents), 0) FROM invoices i WHERE i.user_id = u.id AND i.paid_date IS NULL) AS outstanding_cents
        FROM users u ORDER BY u.created_at DESC, u.id DESC`).all().map((u) => ({ ...u, is_admin: !!u.is_admin })),
    };
  });

  route('POST', '/api/admin/users/:id/admin', (ctx) => {
    adminOnly(ctx);
    const target = db.prepare('SELECT * FROM users WHERE id = ?').get(id(ctx.params.id));
    if (!target) throw new HttpError(404, 'User not found.');
    const make = ctx.body.is_admin === true;
    if (!make && target.is_admin && adminCount() <= 1) throw new HttpError(409, 'There must always be at least one admin.');
    db.prepare('UPDATE users SET is_admin = ? WHERE id = ?').run(make ? 1 : 0, target.id);
    return { ok: true };
  });

  route('DELETE', '/api/admin/users/:id', (ctx) => {
    adminOnly(ctx);
    const target = db.prepare('SELECT * FROM users WHERE id = ?').get(id(ctx.params.id));
    if (!target) throw new HttpError(404, 'User not found.');
    if (target.id === ctx.user.id) throw new HttpError(400, 'Use Settings to delete your own account.');
    if (target.is_admin && adminCount() <= 1) throw new HttpError(409, 'There must always be at least one admin.');
    removeUser(target.id);
    return { ok: true };
  });

  // ======================= clients =======================
  route('GET', '/api/clients', (ctx) => {
    const stats = clientStats(db, ctx.user.id);
    const rows = db.prepare(`
      SELECT c.*, COUNT(i.id) AS invoice_count,
        COALESCE(SUM(CASE WHEN i.paid_date IS NULL THEN i.amount_cents END), 0) AS outstanding_cents
      FROM clients c LEFT JOIN invoices i ON i.client_id = c.id WHERE c.user_id = ? GROUP BY c.id ORDER BY c.name COLLATE NOCASE`).all(ctx.user.id);
    return {
      clients: rows.map((c) => {
        const s = stats.get(c.id);
        return { ...c, score: s ? s.score : null, score_label: scoreLabel(s?.score), avg_days_late: s ? s.avg_days_late : null, on_time_rate: s ? s.on_time_rate : null, paid_count: s ? s.paid_count : 0 };
      }),
    };
  });

  const clientFields = (b) => [
    str(b.name, 120, { required: true, label: 'Client name' }), optEmail(b.email),
    str(b.phone, 40, { label: 'Phone' }), str(b.notes, 500, { label: 'Notes' }),
  ];
  route('POST', '/api/clients', (ctx) => {
    const r = db.prepare('INSERT INTO clients (user_id, name, email, phone, notes) VALUES (?, ?, ?, ?, ?)').run(ctx.user.id, ...clientFields(ctx.body));
    ctx.status = 201;
    return { client: db.prepare('SELECT * FROM clients WHERE id = ?').get(r.lastInsertRowid) };
  });
  route('PUT', '/api/clients/:id', (ctx) => {
    const c = own('clients', ctx.user.id, ctx.params.id);
    db.prepare('UPDATE clients SET name = ?, email = ?, phone = ?, notes = ? WHERE id = ?').run(...clientFields(ctx.body), c.id);
    return { client: db.prepare('SELECT * FROM clients WHERE id = ?').get(c.id) };
  });
  route('DELETE', '/api/clients/:id', (ctx) => {
    const c = own('clients', ctx.user.id, ctx.params.id);
    if (db.prepare('SELECT 1 FROM invoices WHERE client_id = ?').get(c.id)) throw new HttpError(409, 'This client still has invoices. Delete those first.');
    db.prepare('DELETE FROM clients WHERE id = ?').run(c.id);
    return { ok: true };
  });

  // ======================= invoices =======================
  const nextNumber = (userId) => {
    const used = new Set(db.prepare('SELECT number FROM invoices WHERE user_id = ?').all(userId).map((r) => r.number));
    let n = used.size + 1;
    while (used.has(`INV-${String(n).padStart(4, '0')}`)) n++;
    return `INV-${String(n).padStart(4, '0')}`;
  };

  const invoiceFields = (ctx, existing) => {
    const b = ctx.body;
    let clientId;
    if (b.client_id) clientId = own('clients', ctx.user.id, b.client_id).id;
    else if (b.new_client && b.new_client.name) {
      const [name, email, phone, notes] = clientFields(b.new_client);
      clientId = Number(db.prepare('INSERT INTO clients (user_id, name, email, phone, notes) VALUES (?, ?, ?, ?, ?)').run(ctx.user.id, name, email, phone, notes).lastInsertRowid);
    } else throw new HttpError(400, 'Please choose a client.');
    const issue = date(b.issue_date, 'Issue date');
    const due = date(b.due_date, 'Due date');
    if (due < issue) throw new HttpError(400, 'Due date cannot be before the issue date.');
    const number = str(b.number, 40) || existing?.number || nextNumber(ctx.user.id);
    const dup = db.prepare('SELECT id FROM invoices WHERE user_id = ? AND number = ? AND id IS NOT ?').get(ctx.user.id, number, existing?.id ?? null);
    if (dup) throw new HttpError(409, `Invoice number ${number} is already in use.`);
    return {
      clientId, number, description: str(b.description, 300, { label: 'Description' }), amount: cents(b.amount_cents),
      issue, due, fee: pct(b.late_fee_pct),
    };
  };

  route('GET', '/api/invoices', (ctx) => ({ invoices: listInvoices(db, ctx.user.id) }));

  route('POST', '/api/invoices', (ctx) => tx(db, () => {
    const f = invoiceFields(ctx);
    const r = db.prepare(`INSERT INTO invoices (user_id, client_id, number, description, amount_cents, issue_date, due_date, late_fee_pct, public_token)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(ctx.user.id, f.clientId, f.number, f.description, f.amount, f.issue, f.due, f.fee, newToken());
    ctx.status = 201;
    return { invoice: decorated(ctx.user.id, Number(r.lastInsertRowid)) };
  }));

  route('PUT', '/api/invoices/:id', (ctx) => tx(db, () => {
    const inv = own('invoices', ctx.user.id, ctx.params.id);
    const f = invoiceFields(ctx, inv);
    db.prepare(`UPDATE invoices SET client_id = ?, number = ?, description = ?, amount_cents = ?, issue_date = ?, due_date = ?, late_fee_pct = ? WHERE id = ?`)
      .run(f.clientId, f.number, f.description, f.amount, f.issue, f.due, f.fee, inv.id);
    return { invoice: decorated(ctx.user.id, inv.id) };
  }));

  route('DELETE', '/api/invoices/:id', (ctx) => {
    const inv = own('invoices', ctx.user.id, ctx.params.id);
    db.prepare('DELETE FROM invoices WHERE id = ?').run(inv.id);
    return { ok: true };
  });

  route('POST', '/api/invoices/:id/paid', (ctx) => {
    const inv = own('invoices', ctx.user.id, ctx.params.id);
    const paid = ctx.body.paid_date ? date(ctx.body.paid_date, 'Paid date') : today();
    if (paid < inv.issue_date) throw new HttpError(400, 'Paid date cannot be before the issue date.');
    db.prepare('UPDATE invoices SET paid_date = ? WHERE id = ?').run(paid, inv.id);
    return { invoice: decorated(ctx.user.id, inv.id) };
  });

  route('POST', '/api/invoices/:id/reopen', (ctx) => {
    const inv = own('invoices', ctx.user.id, ctx.params.id);
    db.prepare('UPDATE invoices SET paid_date = NULL, claimed_at = NULL WHERE id = ?').run(inv.id);
    return { invoice: decorated(ctx.user.id, inv.id) };
  });

  // Reminder preview (nothing is sent: the user reviews it and sends from their own email app)
  route('GET', '/api/invoices/:id/reminder', (ctx) => {
    const inv = decorated(ctx.user.id, own('invoices', ctx.user.id, ctx.params.id).id);
    const client = own('clients', ctx.user.id, inv.client_id);
    const tone = TONES.includes(ctx.query.get('tone')) ? ctx.query.get('tone') : inv.suggested_tone;
    const draft = buildReminder({ user: ctx.user, client, inv, tone, payUrl: `${baseUrl(ctx.req)}/p/${inv.public_token}` });
    return { ...draft, to: client.email, suggested_tone: inv.suggested_tone, tones: TONES, history: db.prepare('SELECT id, tone, subject, sent_at FROM reminders WHERE invoice_id = ? ORDER BY id DESC').all(inv.id) };
  });

  route('POST', '/api/invoices/:id/reminders', (ctx) => {
    const inv = own('invoices', ctx.user.id, ctx.params.id);
    if (!TONES.includes(ctx.body.tone)) throw new HttpError(400, 'Unknown tone.');
    db.prepare('INSERT INTO reminders (invoice_id, user_id, tone, subject, body) VALUES (?, ?, ?, ?, ?)').run(
      inv.id, ctx.user.id, ctx.body.tone, str(ctx.body.subject, 300, { required: true, label: 'Subject' }), str(ctx.body.body, 5000, { required: true, label: 'Message' }));
    ctx.status = 201;
    return { invoice: decorated(ctx.user.id, inv.id) };
  });

  // ======================= dashboard / data =======================
  route('GET', '/api/dashboard', (ctx) => dashboard(db, ctx.user.id));

  route('POST', '/api/demo', (ctx) => {
    if (db.prepare('SELECT 1 FROM invoices WHERE user_id = ?').get(ctx.user.id)) throw new HttpError(409, 'Sample data can only be added to an empty account.');
    ctx.status = 201;
    return seedDemo(db, ctx.user);
  });

  route('GET', '/api/export.csv', (ctx) => {
    const rows = listInvoices(db, ctx.user.id).map((i) => [i.number, i.client_name, i.client_email, i.description, (i.amount_cents / 100).toFixed(2), i.issue_date, i.due_date, i.paid_date || '']);
    ctx.raw = { type: 'text/csv; charset=utf-8', body: toCsv([['number', 'client', 'client_email', 'description', 'amount', 'issue_date', 'due_date', 'paid_date'], ...rows]), headers: { 'Content-Disposition': 'attachment; filename="nudgepay-invoices.csv"' } };
  });

  route('POST', '/api/import', (ctx) => tx(db, () => {
    const table = parseCsv(String(ctx.body.csv || ''));
    if (table.length < 2) throw new HttpError(400, 'The CSV needs a header row and at least one invoice.');
    if (table.length > 501) throw new HttpError(400, 'Please import at most 500 invoices at a time.');
    const head = table[0].map((h) => h.trim().toLowerCase().replace(/\s+/g, '_'));
    for (const need of ['client', 'amount', 'due_date']) if (!head.includes(need)) throw new HttpError(400, `Missing required column "${need}". Expected: client, amount, due_date (optional: number, client_email, description, issue_date, paid_date).`);
    const col = (r, n) => (r[head.indexOf(n)] ?? '').trim();
    const clientIds = new Map(db.prepare('SELECT id, name FROM clients WHERE user_id = ?').all(ctx.user.id).map((c) => [c.name.toLowerCase(), c.id]));
    const errors = [];
    let imported = 0;
    table.slice(1).forEach((r, k) => {
      const line = k + 2;
      try {
        const name = str(col(r, 'client'), 120, { required: true, label: 'Client' });
        const amount = Math.round(parseFloat(col(r, 'amount').replace(/[^0-9.]/g, '')) * 100);
        const due = date(col(r, 'due_date'), 'due_date');
        const issue = col(r, 'issue_date') ? date(col(r, 'issue_date'), 'issue_date') : addDays(due, -14) > today() ? today() : addDays(due, -14);
        const paid = col(r, 'paid_date') ? date(col(r, 'paid_date'), 'paid_date') : null;
        if (due < issue) throw new HttpError(400, 'due_date is before issue_date');
        let cid = clientIds.get(name.toLowerCase());
        if (!cid) {
          cid = Number(db.prepare('INSERT INTO clients (user_id, name, email) VALUES (?, ?, ?)').run(ctx.user.id, name, optEmail(col(r, 'client_email'))).lastInsertRowid);
          clientIds.set(name.toLowerCase(), cid);
        }
        const number = str(col(r, 'number'), 40) || nextNumber(ctx.user.id);
        if (db.prepare('SELECT 1 FROM invoices WHERE user_id = ? AND number = ?').get(ctx.user.id, number)) throw new HttpError(409, `invoice ${number} already exists`);
        db.prepare(`INSERT INTO invoices (user_id, client_id, number, description, amount_cents, issue_date, due_date, paid_date, late_fee_pct, public_token)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(ctx.user.id, cid, number, str(col(r, 'description'), 300), cents(amount), issue, due, paid, ctx.user.late_fee_pct || 0, newToken());
        imported++;
      } catch (e) {
        errors.push(`Row ${line}: ${e.message}`);
      }
    });
    return { imported, skipped: errors.length, errors: errors.slice(0, 20) };
  }));

  // ======================= public payment page (no login) =======================
  route('GET', '/p/:token', (ctx) => {
    const row = db.prepare(`SELECT i.*, c.name AS client_name, u.name AS owner_name, u.business, u.currency, u.payment_instructions
      FROM invoices i JOIN clients c ON c.id = i.client_id JOIN users u ON u.id = i.user_id WHERE i.public_token = ?`).get(ctx.params.token);
    if (!row) throw new HttpError(404, 'This invoice link is not valid.');
    const inv = decorate(row);
    const paid = inv.status === 'paid';
    const badge = paid ? '<span class="badge green">Paid - thank you!</span>'
      : inv.client_claims_paid ? '<span class="badge amber">Marked as paid - awaiting confirmation</span>'
      : inv.status === 'overdue' ? `<span class="badge red">${inv.days_overdue} days overdue</span>` : '<span class="badge grey">Awaiting payment</span>';
    ctx.raw = {
      type: 'text/html; charset=utf-8',
      body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>Invoice ${esc(inv.number)}</title><link rel="stylesheet" href="/style.css"></head><body class="pay-body"><main class="pay-card">
<p class="eyebrow">${esc(row.business || row.owner_name)}</p><h1>Invoice ${esc(inv.number)}</h1>${badge}
<p class="big">${esc(formatMoney(inv.amount_cents, row.currency))}</p>
<dl><dt>Billed to</dt><dd>${esc(row.client_name)}</dd><dt>For</dt><dd>${esc(inv.description || '-')}</dd><dt>Issued</dt><dd>${esc(formatDate(inv.issue_date))}</dd><dt>Due</dt><dd>${esc(formatDate(inv.due_date))}</dd>
${inv.late_fee_cents > 0 ? `<dt>Late fee so far</dt><dd>${esc(formatMoney(inv.late_fee_cents, row.currency))}</dd>` : ''}</dl>
${row.payment_instructions && !paid ? `<h2>How to pay</h2><pre class="pre">${esc(row.payment_instructions)}</pre>` : ''}
${paid ? '' : inv.client_claims_paid ? '' : `<button id="claim" class="btn primary" data-token="${esc(row.public_token)}">I've paid this invoice</button><p class="muted small" id="claim-msg">Clicking this lets ${esc(row.owner_name)} know. They'll confirm once the funds arrive.</p>`}
</main><script src="/pay.js"></script></body></html>`,
    };
  }, { auth: false });

  route('POST', '/api/public/:token/claim', (ctx) => {
    const inv = db.prepare('SELECT id, paid_date FROM invoices WHERE public_token = ?').get(ctx.params.token);
    if (!inv) throw new HttpError(404, 'Invalid link.');
    if (!inv.paid_date) db.prepare("UPDATE invoices SET claimed_at = COALESCE(claimed_at, datetime('now')) WHERE id = ?").run(inv.id);
    return { ok: true };
  }, { auth: false });

  // ======================= request pipeline =======================
  async function readBody(req) {
    const chunks = [];
    let size = 0;
    for await (const c of req) {
      size += c.length;
      if (size > 2_000_000) throw new HttpError(413, 'Request too large.');
      chunks.push(c);
    }
    if (!size) return {};
    try {
      const v = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      return v && typeof v === 'object' ? v : {};
    } catch { throw new HttpError(400, 'Invalid JSON.'); }
  }

  const SECURITY = {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
  };

  async function serveStatic(pathname, res) {
    const rel = pathname === '/' ? '/index.html' : pathname === '/app' ? '/app.html' : pathname;
    const file = normalize(join(publicDir, rel));
    if (file !== publicDir && !file.startsWith(publicDir + sep)) throw new HttpError(404, 'Not found.');
    try {
      const data = await readFile(file);
      res.writeHead(200, { ...SECURITY, 'Content-Type': MIME[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
      res.end(data);
    } catch { throw new HttpError(404, 'Not found.'); }
  }

  return async function handler(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const send = (status, type, body, extra = {}) => {
      res.writeHead(status, { ...SECURITY, 'Content-Type': type, 'Cache-Control': 'no-store', ...extra });
      res.end(body);
    };
    try {
      const secure = req.headers['x-forwarded-proto'] === 'https' || !!req.socket.encrypted || process.env.COOKIE_SECURE === '1';
      const ctx = { req, res, url, query: url.searchParams, params: {}, body: {}, status: 200, secure, ip: req.socket.remoteAddress || '?' };
      ctx.token = parseCookies(req.headers.cookie)[COOKIE];

      let matched = null;
      for (const r of routes) {
        if (r.method !== req.method) continue;
        const m = r.re.exec(url.pathname);
        if (m) { matched = r; r.keys.forEach((k, i) => (ctx.params[k] = decodeURIComponent(m[i + 1]))); break; }
      }
      if (!matched) {
        if (url.pathname.startsWith('/api/')) throw new HttpError(404, 'Not found.');
        if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Method not allowed.');
        return await serveStatic(decodeURIComponent(url.pathname), res);
      }

      if (!['GET', 'HEAD'].includes(req.method)) {
        // CSRF defence: JSON-only bodies (can't be sent cross-site without CORS preflight) + Origin check.
        if (!/^application\/json/i.test(req.headers['content-type'] || '')) throw new HttpError(415, 'Content-Type must be application/json.');
        const origin = req.headers.origin;
        if (origin && new URL(origin).host !== req.headers.host) throw new HttpError(403, 'Cross-origin request blocked.');
        ctx.body = await readBody(req);
      }
      if (matched.auth) {
        ctx.user = getSessionUser(db, ctx.token);
        if (!ctx.user) throw new HttpError(401, 'Please log in.');
      }
      const out = await matched.handler(ctx);
      const extra = ctx.setCookie ? { 'Set-Cookie': ctx.setCookie } : {};
      if (ctx.raw) return send(ctx.status, ctx.raw.type, ctx.raw.body, { ...ctx.raw.headers, ...extra });
      return send(ctx.status, 'application/json; charset=utf-8', JSON.stringify(out ?? {}), extra);
    } catch (e) {
      if (e instanceof HttpError) {
        const wantsHtml = !url.pathname.startsWith('/api/') && req.method === 'GET';
        if (wantsHtml) return send(e.status, 'text/html; charset=utf-8', `<!doctype html><meta charset="utf-8"><title>${e.status}</title><link rel="stylesheet" href="/style.css"><body class="pay-body"><main class="pay-card"><h1>${e.status}</h1><p>${esc(e.message)}</p><a href="/">Back to NudgePay</a></main>`);
        return send(e.status, 'application/json; charset=utf-8', JSON.stringify({ error: e.message }));
      }
      console.error(e);
      return send(500, 'application/json; charset=utf-8', JSON.stringify({ error: 'Something went wrong on our side.' }));
    }
  };
}
