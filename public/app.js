// NudgePay front end - vanilla JS, no build step.

const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const state = { user: null, clients: [], invoices: [], dash: null, filter: 'all', q: '', authMode: 'login', admin: null };

// ---------- helpers ----------
const money = (c, compact = false) =>
  new Intl.NumberFormat(undefined, { style: 'currency', currency: state.user?.currency || 'AUD', ...(compact ? { notation: 'compact', maximumFractionDigits: 1 } : {}) }).format(c / 100);
const fmtDate = (iso) => (iso ? new Date(iso + 'T00:00:00').toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const shortDate = (iso) => new Date(iso + 'T00:00:00').toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
const localToday = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const addDaysISO = (iso, n) => { const d = new Date(iso + 'T00:00:00'); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const toCents = (v) => Math.round(parseFloat(String(v).replace(/[^0-9.]/g, '')) * 100);

async function api(method, path, body) {
  const opts = { method, headers: {} };
  if (method !== 'GET') { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body ?? {}); }
  const r = await fetch('/api' + path, opts);
  let data = null;
  try { data = await r.json(); } catch { /* not json */ }
  if (!r.ok) {
    if (r.status === 401 && state.user && !path.startsWith('/auth')) { state.user = null; render(); throw new Error('Your session expired. Please log in again.'); }
    throw new Error(data?.error || `Request failed (${r.status})`);
  }
  return data;
}

function toast(msg, bad = false) {
  const el = document.createElement('div');
  el.className = 'toast' + (bad ? ' bad' : '');
  el.textContent = msg;
  $('#toasts').append(el);
  setTimeout(() => el.remove(), 3500);
}
const guard = (fn) => async (...a) => { try { return await fn(...a); } catch (e) { toast(e.message, true); } };

const modal = $('#modal');
function openModal(html) { modal.innerHTML = `<div class="dlg">${html}</div>`; if (!modal.open) modal.showModal(); const f = modal.querySelector('input:not([type=hidden]),textarea,select'); f?.focus(); }
function closeModal() { if (modal.open) modal.close(); }
modal.addEventListener('click', (e) => { if (e.target === modal) closeModal(); });

// ---------- data loading ----------
async function loadAll() {
  const [c, i, d] = await Promise.all([api('GET', '/clients'), api('GET', '/invoices'), api('GET', '/dashboard')]);
  state.clients = c.clients; state.invoices = i.invoices; state.dash = d;
}
const refresh = async () => { await loadAll(); renderView(); updateNavCount(); };

// ---------- routing ----------
const routes = { dashboard: viewDashboard, invoices: viewInvoices, clients: viewClients, settings: viewSettings, admin: viewAdmin };
const currentRoute = () => {
  const r = location.hash.replace('#/', '') || 'dashboard';
  if (r === 'admin' && !state.user?.is_admin) return 'dashboard';
  return routes[r] ? r : 'dashboard';
};
window.addEventListener('hashchange', () => { if (state.user) { renderView(); highlightNav(); if (currentRoute() === 'admin') loadAdmin(); } });

async function boot() {
  if (location.hash === '#/signup') state.authMode = 'signup';
  try { state.user = (await api('GET', '/me')).user; await loadAll(); } catch { state.user = null; }
  render();
  if (state.user && currentRoute() === 'admin') loadAdmin();
}
window.addEventListener('hashchange', () => { if (!state.user) { state.authMode = location.hash === '#/signup' ? 'signup' : 'login'; renderAuth(); } });

function render() {
  if (!state.user) return renderAuth();
  $('#root').innerHTML = `
  <div class="shell">
    <aside class="side">
      <a class="logo" href="/" title="Back to the website" style="text-decoration:none;color:inherit"><i>&#10003;</i> NudgePay</a>
      <nav class="nav">
        <a href="#/dashboard" data-r="dashboard">&#9632; Dashboard</a>
        <a href="#/invoices" data-r="invoices">&#9776; Invoices <span class="count" id="navcount" hidden></span></a>
        <a href="#/clients" data-r="clients">&#9679; Clients</a>
        <a href="#/settings" data-r="settings">&#9881; Settings</a>
        ${state.user.is_admin ? '<a href="#/admin" data-r="admin">&#9733; Admin</a>' : ''}
      </nav>
      <div class="who"><b>${esc(state.user.name)}${state.user.is_admin ? ' <span class="badge blue">admin</span>' : ''}</b><span class="muted">${esc(state.user.business || state.user.email)}</span><br><button class="btn sm ghost" data-act="logout">Log out</button></div>
    </aside>
    <main class="main" id="view"></main>
  </div>`;
  highlightNav(); renderView(); updateNavCount();
}
function highlightNav() { document.querySelectorAll('.nav a').forEach((a) => a.classList.toggle('on', a.dataset.r === currentRoute())); }
function updateNavCount() {
  const el = $('#navcount'); if (!el) return;
  const n = state.dash?.overdue_count || 0;
  el.hidden = !n; el.textContent = n;
}
function renderView() { const v = $('#view'); if (!v) return; v.innerHTML = routes[currentRoute()](); afterRender(); }

// ---------- auth ----------
function renderAuth() {
  const signup = state.authMode === 'signup';
  $('#root').innerHTML = `
  <div class="auth">
    <section class="auth-hero">
      <a class="logo" href="/" style="text-decoration:none;color:inherit"><i>&#10003;</i> NudgePay</a>
      <h1>Get paid faster, without the awkward emails.</h1>
      <p>Track every invoice, nudge the right client at the right time in the right tone, and see your cash flow before it happens.</p>
      <ul>
        <li>Escalating reminders written for you (gentle &rarr; friendly &rarr; firm &rarr; final)</li>
        <li>Client reliability scores learned from how they actually pay</li>
        <li>An 8-week cash-flow forecast and a daily chase list</li>
        <li>A shareable pay page where clients can say "I've paid"</li>
      </ul>
    </section>
    <section class="auth-form-wrap">
      <div class="auth-card">
        <p class="small" style="margin:0 0 1rem"><a href="/">&larr; Back to home</a></p>
        <h2>${signup ? 'Create your account' : 'Welcome back'}</h2>
        <p class="muted" style="margin:0">${signup ? 'Free to try. No credit card.' : 'Log in to see who owes you money.'}</p>
        <div class="tabs" role="tablist"><button type="button" class="${signup ? '' : 'on'}" data-mode="login">Log in</button><button type="button" class="${signup ? 'on' : ''}" data-mode="signup">Sign up</button></div>
        <form id="authform" novalidate>
          <div class="err" id="autherr" hidden role="alert"></div>
          ${signup ? '<label>Your name<input name="name" autocomplete="name" required maxlength="100"></label><label>Business name <span class="hint">(optional)</span><input name="business" autocomplete="organization" maxlength="120"></label>' : ''}
          <label>Email<input name="email" type="email" autocomplete="email" required></label>
          <label>Password ${signup ? '<span class="hint">(8+ characters)</span>' : ''}<input name="password" type="password" autocomplete="${signup ? 'new-password' : 'current-password'}" required minlength="${signup ? 8 : 1}"></label>
          <button class="btn primary" style="width:100%;justify-content:center;padding:.7rem" id="authbtn">${signup ? 'Create account' : 'Log in'}</button>
        </form>
      </div>
    </section>
  </div>`;
}

document.addEventListener('submit', async (e) => {
  const form = e.target;
  if (form.id === 'authform') {
    e.preventDefault();
    const btn = $('#authbtn'), err = $('#autherr');
    err.hidden = true; btn.disabled = true;
    const body = Object.fromEntries(new FormData(form));
    try {
      const r = await api('POST', `/auth/${state.authMode}`, body);
      state.user = r.user; await loadAll(); location.hash = '#/dashboard'; render();
      if (state.authMode === 'signup') toast(`Welcome, ${state.user.name.split(' ')[0]}!`);
    } catch (ex) { err.textContent = ex.message; err.hidden = false; btn.disabled = false; }
  }
  if (form.dataset.form) { e.preventDefault(); forms[form.dataset.form]?.(form); }
});

// ---------- dashboard ----------
function statusBadge(i) {
  if (i.status === 'paid') return '<span class="badge green">Paid</span>';
  const claim = i.client_claims_paid ? ' <span class="badge blue" title="Client clicked \'I\'ve paid\' on the pay page">Client says paid</span>' : '';
  if (i.status === 'overdue') return `<span class="badge red">${i.days_overdue}d overdue</span>${claim}`;
  if (i.status === 'due_soon') return `<span class="badge amber">${i.days_until_due === 0 ? 'Due today' : `Due in ${i.days_until_due}d`}</span>${claim}`;
  return `<span class="badge grey">Due ${shortDate(i.due_date)}</span>${claim}`;
}
const toneBadge = (t) => `<span class="badge ${{ gentle: 'grey', friendly: 'amber', firm: 'red', final: 'red' }[t]}">${t}</span>`;

function viewDashboard() {
  const d = state.dash;
  if (!d.invoice_count) {
    return `<div class="page-head"><h1>Hi ${esc(state.user.name.split(' ')[0])} &#128075;</h1></div>
    <div class="card empty"><h3>Let's get your first invoices in</h3><p>Add an invoice, import a CSV, or explore with realistic sample data.</p>
    <div class="acts" style="justify-content:center"><button class="btn primary" data-act="new-invoice">New invoice</button><button class="btn" data-act="import">Import CSV</button><button class="btn" data-act="demo">Load sample data</button></div></div>`;
  }
  const f = d.forecast;
  const next30 = f.weeks.slice(0, 4).reduce((t, w) => t + w.cents, 0);
  return `
  <div class="page-head"><div><h1>Dashboard</h1><span class="muted">${esc(fmtDate(d.today))}</span></div><div class="actions"><button class="btn primary" data-act="new-invoice">+ New invoice</button></div></div>
  <div class="stats">
    <div class="card stat"><div class="k">Outstanding</div><div class="v">${money(d.outstanding_cents)}</div><div class="d">${d.open_count} open invoice${d.open_count === 1 ? '' : 's'}</div></div>
    <div class="card stat ${d.overdue_cents ? 'warn' : ''}"><div class="k">Overdue</div><div class="v">${money(d.overdue_cents)}</div><div class="d">${d.overdue_count} invoice${d.overdue_count === 1 ? '' : 's'} past due</div></div>
    <div class="card stat"><div class="k">Collected (30d)</div><div class="v">${money(d.collected_30d_cents)}</div><div class="d">${d.on_time_rate == null ? 'No paid invoices yet' : `${d.on_time_rate}% paid on time`}</div></div>
    <div class="card stat"><div class="k">Avg. days to get paid</div><div class="v">${d.avg_days_to_pay ?? '-'}</div><div class="d">from invoice date</div></div>
  </div>
  <div class="grid2">
    <section class="card"><h2>Today's chase list</h2><p class="sub">Ranked by amount &times; lateness. Anyone you nudged in the last 3 days is skipped.</p>
      ${d.chase.length ? `<ul class="chase">${d.chase.map((i) => `
        <li><div class="who"><b>${esc(i.client_name)}</b><span class="muted small">${esc(i.number)} &middot; ${statusBadge(i)} ${i.reminders_count ? `&middot; nudged ${i.reminders_count}&times;` : ''}</span></div>
        <div class="amt">${money(i.total_due_cents)}${i.late_fee_cents ? `<div class="small muted">incl. ${money(i.late_fee_cents)} fee</div>` : ''}</div>
        <button class="btn sm primary" data-act="remind" data-id="${i.id}">Nudge</button></li>`).join('')}</ul>`
        : '<div class="empty">&#127881; Nobody to chase right now.</div>'}
      ${d.claimed ? `<p class="small" style="margin:.75rem 0 0">&#128153; ${d.claimed} client${d.claimed === 1 ? ' says' : 's say'} they've paid - <a href="#/invoices" data-filter="claimed">confirm in Invoices</a>.</p>` : ''}
    </section>
    <section class="card"><h2>Cash-flow forecast</h2><p class="sub">When money will <em>probably</em> land, based on how each client has paid you before. Next 4 weeks: <b>${money(next30)}</b></p>${forecastChart(f)}</section>
  </div>
  <section class="card"><h2>Client reliability</h2><p class="sub">Score = on-time rate + how quickly they pay when late.</p>
    <div class="tablewrap"><table><thead><tr><th>Client</th><th>Score</th><th>Avg days late</th><th class="right">Outstanding</th></tr></thead><tbody>
    ${state.clients.filter((c) => c.invoice_count).sort((a, b) => (a.score ?? 101) - (b.score ?? 101)).slice(0, 6).map((c) => `<tr><td><b>${esc(c.name)}</b></td><td>${scoreBadge(c)}</td><td>${c.avg_days_late == null ? '<span class="muted">-</span>' : c.avg_days_late}</td><td class="right">${money(c.outstanding_cents)}</td></tr>`).join('')}
    </tbody></table></div></section>`;
}

function forecastChart(f) {
  const bars = [...f.weeks.map((w, i) => ({ label: i === 0 ? 'This wk' : shortDate(w.week_start), cents: w.cents, count: w.count })), { label: 'Later', cents: f.later.cents, count: f.later.count, later: true }];
  const max = Math.max(...bars.map((b) => b.cents), 1);
  const W = 520, H = 190, pad = 24, bw = (W - pad) / bars.length;
  const parts = bars.map((b, i) => {
    const h = Math.round((b.cents / max) * (H - 60));
    const x = pad / 2 + i * bw + bw * 0.14, w = bw * 0.72, y = H - 28 - h;
    return `<g><title>${esc(b.label)}: ${esc(money(b.cents))} (${b.count} invoice${b.count === 1 ? '' : 's'})</title>
      <rect class="bar ${b.later ? 'later' : ''}" x="${x}" y="${y}" width="${w}" height="${Math.max(h, b.cents ? 2 : 0)}" rx="4"/>
      ${b.cents ? `<text class="val" x="${x + w / 2}" y="${y - 5}" text-anchor="middle">${esc(money(b.cents, true))}</text>` : ''}
      <text x="${x + w / 2}" y="${H - 10}" text-anchor="middle">${esc(b.label)}</text></g>`;
  }).join('');
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Expected cash by week"><line x1="0" x2="${W}" y1="${H - 28}" y2="${H - 28}"/>${parts}</svg>`;
}

function scoreBadge(c) {
  const label = { great: 'Reliable', ok: 'Fair', risky: 'Slow payer', new: 'No history' }[c.score_label];
  return `<span class="score ${c.score_label}"><span class="ring">${c.score ?? '-'}</span><span class="small">${label}</span></span>`;
}

// ---------- invoices ----------
function viewInvoices() {
  const q = state.q.toLowerCase();
  const list = state.invoices.filter((i) => {
    if (state.filter === 'open' && i.status === 'paid') return false;
    if (state.filter === 'overdue' && i.status !== 'overdue') return false;
    if (state.filter === 'paid' && i.status !== 'paid') return false;
    if (state.filter === 'claimed' && !i.client_claims_paid) return false;
    return !q || `${i.number} ${i.client_name} ${i.description}`.toLowerCase().includes(q);
  });
  const chip = (k, l) => `<button class="chip ${state.filter === k ? 'on' : ''}" data-filter="${k}">${l}</button>`;
  return `
  <div class="page-head"><h1>Invoices</h1><div class="actions">
    <button class="btn" data-act="import">Import CSV</button><a class="btn" href="/api/export.csv" download>Export CSV</a><button class="btn primary" data-act="new-invoice">+ New invoice</button></div></div>
  <div class="toolbar"><div class="chips">${chip('all', 'All')}${chip('open', 'Open')}${chip('overdue', 'Overdue')}${chip('claimed', 'Client says paid')}${chip('paid', 'Paid')}</div>
    <input type="search" id="search" placeholder="Search invoices..." value="${esc(state.q)}" aria-label="Search invoices"></div>
  <div class="card" style="padding:.4rem .6rem"><div class="tablewrap"><table>
    <thead><tr><th>Invoice</th><th>Client</th><th>Due</th><th class="right">Amount</th><th>Status</th><th></th></tr></thead><tbody>
    ${list.map((i) => `<tr>
      <td><b>${esc(i.number)}</b><div class="sub">${esc(i.description)}</div></td>
      <td>${esc(i.client_name)}</td><td class="nowrap">${fmtDate(i.due_date)}</td>
      <td class="right nowrap"><b>${money(i.amount_cents)}</b>${i.late_fee_cents ? `<div class="sub">+${money(i.late_fee_cents)} fee</div>` : ''}</td>
      <td>${statusBadge(i)}${i.reminders_count ? `<div class="sub">nudged ${i.reminders_count}&times;</div>` : ''}</td>
      <td><div class="acts">
        ${i.status !== 'paid' ? `<button class="btn sm primary" data-act="remind" data-id="${i.id}">Nudge</button><button class="btn sm" data-act="paid" data-id="${i.id}">Mark paid</button>` : `<button class="btn sm" data-act="reopen" data-id="${i.id}">Reopen</button>`}
        <button class="btn sm ghost" data-act="copylink" data-token="${esc(i.public_token)}" title="Copy the client-facing pay link">&#128279;</button>
        <button class="btn sm ghost" data-act="edit-invoice" data-id="${i.id}" title="Edit">&#9998;</button>
        <button class="btn sm ghost danger" data-act="del-invoice" data-id="${i.id}" title="Delete">&#10005;</button></div></td></tr>`).join('') || `<tr><td colspan="6" class="empty">${state.invoices.length ? 'No invoices match.' : 'No invoices yet.'}</td></tr>`}
    </tbody></table></div></div>`;
}

const forms = {};

function invoiceForm(inv) {
  const edit = !!inv;
  const t = localToday();
  const clientOpts = state.clients.map((c) => `<option value="${c.id}" ${inv?.client_id === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('');
  openModal(`<h2>${edit ? 'Edit invoice' : 'New invoice'}</h2>
  <form data-form="invoice" data-id="${inv?.id || ''}">
    <div class="err" hidden role="alert"></div>
    <label>Client<select name="client_id" id="clientsel">${clientOpts}<option value="__new" ${!state.clients.length ? 'selected' : ''}>+ New client...</option></select></label>
    <div class="row" id="newclient" ${state.clients.length ? 'hidden' : ''}><label>Client name<input name="nc_name" maxlength="120"></label><label>Client email<input name="nc_email" type="email"></label></div>
    <div class="row"><label>Invoice # <span class="hint">(auto if blank)</span><input name="number" value="${esc(inv?.number || '')}" maxlength="40"></label>
      <label>Amount (${esc(state.user.currency)})<input name="amount" inputmode="decimal" required value="${inv ? (inv.amount_cents / 100).toFixed(2) : ''}" placeholder="0.00"></label></div>
    <label>Description<input name="description" maxlength="300" value="${esc(inv?.description || '')}" placeholder="e.g. Website redesign - milestone 2"></label>
    <div class="row three"><label>Issued<input name="issue_date" type="date" required value="${inv?.issue_date || t}"></label>
      <label>Due<input name="due_date" type="date" required value="${inv?.due_date || addDaysISO(t, 14)}"></label>
      <label>Late fee % / month<input name="late_fee_pct" type="number" min="0" max="100" step="0.1" value="${inv ? inv.late_fee_pct : state.user.late_fee_pct}"></label></div>
    <div class="foot"><button type="button" class="btn" data-act="close">Cancel</button><button class="btn primary">${edit ? 'Save changes' : 'Create invoice'}</button></div>
  </form>`);
}
forms.invoice = guard(async (form) => {
  const f = Object.fromEntries(new FormData(form));
  const err = $('.err', form);
  const body = {
    number: f.number, description: f.description, amount_cents: toCents(f.amount), issue_date: f.issue_date, due_date: f.due_date, late_fee_pct: Number(f.late_fee_pct || 0),
  };
  if (f.client_id === '__new') body.new_client = { name: f.nc_name, email: f.nc_email }; else body.client_id = Number(f.client_id);
  if (!Number.isInteger(body.amount_cents)) { err.textContent = 'Please enter a valid amount.'; err.hidden = false; return; }
  try {
    await api(form.dataset.id ? 'PUT' : 'POST', form.dataset.id ? `/invoices/${form.dataset.id}` : '/invoices', body);
  } catch (e) { err.textContent = e.message; err.hidden = false; return; }
  closeModal(); await refresh(); toast(form.dataset.id ? 'Invoice updated' : 'Invoice created');
});

// ---------- reminder dialog ----------
async function openReminder(id, tone) {
  const r = await api('GET', `/invoices/${id}/reminder${tone ? `?tone=${tone}` : ''}`);
  const inv = state.invoices.find((i) => i.id === id);
  openModal(`<h2>Nudge ${esc(inv.client_name)}</h2>
  <form data-form="reminder" data-id="${id}">
    <div class="row"><label>Tone <span class="hint">(suggested: ${esc(r.suggested_tone)})</span>
      <select name="tone" id="tonesel">${r.tones.map((t) => `<option value="${t}" ${t === r.tone ? 'selected' : ''}>${t[0].toUpperCase() + t.slice(1)}</option>`).join('')}</select></label>
      <label>To<input name="to" value="${esc(r.to)}" placeholder="client email" type="email"></label></div>
    <label>Subject<input name="subject" value="${esc(r.subject)}"></label>
    <label>Message<textarea class="body" name="body">${esc(r.body)}</textarea></label>
    <p class="small muted" style="margin:0">NudgePay never emails your clients behind your back - copy it or open it in your mail app, then log it so the chase list knows.</p>
    ${r.history.length ? `<div class="history">Previous nudges: ${r.history.map((h) => `${esc(h.tone)} (${esc(h.sent_at.slice(0, 10))})`).join(', ')}</div>` : ''}
    <div class="foot"><button type="button" class="btn" data-act="close">Close</button><button type="button" class="btn" data-act="copy-reminder">Copy</button>
      <button type="button" class="btn" data-act="mailto-reminder">Open in email app</button><button class="btn primary">Log as sent</button></div>
  </form>`);
}
forms.reminder = guard(async (form) => {
  const f = Object.fromEntries(new FormData(form));
  await api('POST', `/invoices/${form.dataset.id}/reminders`, { tone: f.tone, subject: f.subject, body: f.body });
  closeModal(); await refresh(); toast('Nudge logged - skipping this client for 3 days');
});

// ---------- clients ----------
function viewClients() {
  return `<div class="page-head"><h1>Clients</h1><div class="actions"><button class="btn primary" data-act="new-client">+ New client</button></div></div>
  <div class="card" style="padding:.4rem .6rem"><div class="tablewrap"><table><thead><tr><th>Client</th><th>Reliability</th><th>Avg days late</th><th>Invoices</th><th class="right">Outstanding</th><th></th></tr></thead><tbody>
  ${state.clients.map((c) => `<tr><td><b>${esc(c.name)}</b><div class="sub">${esc(c.email || 'no email')}</div></td><td>${scoreBadge(c)}</td>
    <td>${c.avg_days_late == null ? '<span class="muted">-</span>' : c.avg_days_late}</td><td>${c.invoice_count}</td><td class="right">${money(c.outstanding_cents)}</td>
    <td><div class="acts"><button class="btn sm ghost" data-act="edit-client" data-id="${c.id}">&#9998;</button><button class="btn sm ghost danger" data-act="del-client" data-id="${c.id}">&#10005;</button></div></td></tr>`).join('')
    || '<tr><td colspan="6" class="empty">No clients yet.</td></tr>'}
  </tbody></table></div></div>`;
}
function clientForm(c) {
  openModal(`<h2>${c ? 'Edit client' : 'New client'}</h2><form data-form="client" data-id="${c?.id || ''}"><div class="err" hidden role="alert"></div>
    <label>Name<input name="name" required maxlength="120" value="${esc(c?.name || '')}"></label>
    <div class="row"><label>Email<input name="email" type="email" value="${esc(c?.email || '')}"></label><label>Phone<input name="phone" maxlength="40" value="${esc(c?.phone || '')}"></label></div>
    <label>Notes<textarea name="notes" maxlength="500">${esc(c?.notes || '')}</textarea></label>
    <div class="foot"><button type="button" class="btn" data-act="close">Cancel</button><button class="btn primary">Save</button></div></form>`);
}
forms.client = guard(async (form) => {
  const body = Object.fromEntries(new FormData(form)), err = $('.err', form);
  try { await api(form.dataset.id ? 'PUT' : 'POST', form.dataset.id ? `/clients/${form.dataset.id}` : '/clients', body); }
  catch (e) { err.textContent = e.message; err.hidden = false; return; }
  closeModal(); await refresh(); toast('Client saved');
});

// ---------- settings ----------
function viewSettings() {
  const u = state.user;
  return `<div class="page-head"><h1>Settings</h1></div>
  <div class="grid2" style="align-items:start">
  <section class="card"><h2>Your business</h2><p class="sub">Used in reminder emails and on your client-facing pay page.</p>
    <form data-form="profile"><div class="err" hidden role="alert"></div>
      <div class="row"><label>Your name<input name="name" value="${esc(u.name)}" required maxlength="100"></label><label>Business name<input name="business" value="${esc(u.business)}" maxlength="120"></label></div>
      <div class="row"><label>Currency<select name="currency">${['AUD', 'USD', 'GBP', 'EUR', 'NZD', 'CAD', 'INR', 'SGD'].map((c) => `<option ${c === u.currency ? 'selected' : ''}>${c}</option>`).join('')}</select></label>
      <label>Default late fee <span class="hint">% per month</span><input name="late_fee_pct" type="number" min="0" max="100" step="0.1" value="${u.late_fee_pct}"></label></div>
      <label>How clients should pay you<textarea name="payment_instructions" maxlength="1000" placeholder="e.g. Bank transfer: BSB 000-000, Acc 12345678 or PayID hello@yourbiz.com">${esc(u.payment_instructions)}</textarea></label>
      <button class="btn primary">Save settings</button></form></section>
  <div style="display:grid;gap:1rem">
  <section class="card"><h2>Change password</h2><p class="sub">Other devices will be signed out.</p>
    <form data-form="password"><div class="err" hidden role="alert"></div>
      <label>Current password<input name="current" type="password" autocomplete="current-password" required></label>
      <label>New password<input name="next" type="password" autocomplete="new-password" minlength="8" required></label><button class="btn">Update password</button></form></section>
  <section class="card"><h2>Delete account</h2><p class="sub">Permanently removes your account and all your invoices, clients and history.</p><button class="btn danger" data-act="delete-account">Delete my account...</button></section></div></div>`;
}
forms.profile = guard(async (form) => {
  const err = $('.err', form); err.hidden = true;
  try { state.user = (await api('PATCH', '/me', Object.fromEntries(new FormData(form)))).user; }
  catch (e) { err.textContent = e.message; err.hidden = false; return; }
  await refresh(); toast('Settings saved');
});
forms.password = guard(async (form) => {
  const err = $('.err', form); err.hidden = true;
  try { await api('POST', '/me/password', Object.fromEntries(new FormData(form))); }
  catch (e) { err.textContent = e.message; err.hidden = false; return; }
  form.reset(); toast('Password updated');
});
forms.deleteaccount = guard(async (form) => {
  const err = $('.err', form); err.hidden = true;
  try { await api('DELETE', '/me', Object.fromEntries(new FormData(form))); }
  catch (e) { err.textContent = e.message; err.hidden = false; return; }
  closeModal(); state.user = null; state.authMode = 'signup'; render(); toast('Your account has been deleted');
});

// ---------- admin ----------
async function loadAdmin() {
  try {
    const [stats, users] = await Promise.all([api('GET', '/admin/stats'), api('GET', '/admin/users')]);
    state.admin = { stats: stats, users: users.users };
    if (currentRoute() === 'admin') renderView();
  } catch (e) { toast(e.message, true); }
}
function viewAdmin() {
  const a = state.admin;
  if (!a) return '<div class="page-head"><h1>Admin</h1></div><div class="card empty">Loading...</div>';
  const s = a.stats, card = (k, v, d) => `<div class="card stat"><div class="k">${k}</div><div class="v">${v}</div><div class="d">${d}</div></div>`;
  return `<div class="page-head"><div><h1>Admin</h1><span class="muted">Everything across all accounts</span></div><div class="actions"><button class="btn" data-act="admin-refresh">Refresh</button></div></div>
  <div class="stats">
    ${card('Users', s.users, `${s.new_users_7d} new in 7 days &middot; ${s.admins} admin${s.admins === 1 ? '' : 's'}`)}
    ${card('Invoices', s.invoices, `${s.clients} clients &middot; ${s.reminders} reminders logged`)}
    ${card('Tracked value', money(s.tracked_cents, true), 'all invoices ever added')}
    ${card('Outstanding', money(s.outstanding_cents, true), `${money(s.collected_cents, true)} collected`)}
  </div>
  <section class="card" style="padding:.4rem .6rem"><div class="tablewrap"><table>
    <thead><tr><th>User</th><th>Business</th><th>Joined</th><th class="right">Invoices</th><th class="right">Outstanding</th><th>Role</th><th></th></tr></thead><tbody>
    ${a.users.map((u) => { const me = u.id === state.user.id; return `<tr>
      <td><b>${esc(u.name)}</b>${me ? ' <span class="badge grey">you</span>' : ''}<div class="sub">${esc(u.email)}</div></td>
      <td>${esc(u.business || '-')}</td><td class="nowrap">${esc(u.created_at.slice(0, 10))}</td>
      <td class="right">${u.invoice_count}</td><td class="right">${money(u.outstanding_cents)}</td>
      <td>${u.is_admin ? '<span class="badge blue">Admin</span>' : '<span class="badge grey">User</span>'}</td>
      <td><div class="acts"><button class="btn sm" data-act="admin-toggle" data-id="${u.id}">${u.is_admin ? 'Remove admin' : 'Make admin'}</button>${me ? '' : `<button class="btn sm ghost danger" data-act="admin-delete" data-id="${u.id}" title="Delete user">&#10005;</button>`}</div></td></tr>`; }).join('')}
    </tbody></table></div></section>`;
}

// ---------- import ----------
function importDialog() {
  openModal(`<h2>Import invoices from CSV</h2><form data-form="import"><div class="err" hidden role="alert"></div>
    <p class="small muted" style="margin-top:0">Required columns: <code>client</code>, <code>amount</code>, <code>due_date</code> (YYYY-MM-DD). Optional: <code>number</code>, <code>client_email</code>, <code>description</code>, <code>issue_date</code>, <code>paid_date</code>.</p>
    <label>Choose a .csv file<input type="file" id="csvfile" accept=".csv,text/csv"></label>
    <label>...or paste CSV<textarea name="csv" rows="7" placeholder="client,amount,due_date&#10;Acme,1200,2026-07-01"></textarea></label>
    <div class="foot"><button type="button" class="btn" data-act="close">Cancel</button><button class="btn primary">Import</button></div></form>`);
}
forms.import = guard(async (form) => {
  const err = $('.err', form); err.hidden = true;
  try {
    const r = await api('POST', '/import', { csv: new FormData(form).get('csv') });
    closeModal(); await refresh();
    toast(`Imported ${r.imported} invoice${r.imported === 1 ? '' : 's'}${r.skipped ? `, skipped ${r.skipped}` : ''}`, r.skipped > 0 && !r.imported);
    if (r.errors.length) console.warn('Import issues:\n' + r.errors.join('\n'));
  } catch (e) { err.textContent = e.message; err.hidden = false; }
});

// ---------- events ----------
const byId = (list, id) => list.find((x) => x.id === Number(id));
const actions = {
  logout: async () => { await api('POST', '/auth/logout'); state.user = null; state.authMode = 'login'; render(); },
  close: () => closeModal(),
  'new-invoice': () => invoiceForm(),
  'edit-invoice': (el) => invoiceForm(byId(state.invoices, el.dataset.id)),
  'del-invoice': async (el) => { const i = byId(state.invoices, el.dataset.id); if (confirm(`Delete invoice ${i.number}? This can't be undone.`)) { await api('DELETE', `/invoices/${i.id}`); await refresh(); toast('Invoice deleted'); } },
  paid: async (el) => { await api('POST', `/invoices/${el.dataset.id}/paid`, {}); await refresh(); toast('Marked as paid \u{1F389}'); },
  reopen: async (el) => { await api('POST', `/invoices/${el.dataset.id}/reopen`, {}); await refresh(); toast('Invoice reopened'); },
  remind: (el) => openReminder(Number(el.dataset.id)),
  copylink: async (el) => { await navigator.clipboard.writeText(`${location.origin}/p/${el.dataset.token}`); toast('Pay link copied - share it with your client'); },
  'new-client': () => clientForm(),
  'edit-client': (el) => clientForm(byId(state.clients, el.dataset.id)),
  'del-client': async (el) => { const c = byId(state.clients, el.dataset.id); if (confirm(`Delete client ${c.name}?`)) { await api('DELETE', `/clients/${c.id}`); await refresh(); toast('Client deleted'); } },
  'admin-refresh': () => loadAdmin(),
  'admin-toggle': async (el) => {
    const u = byId(state.admin.users, el.dataset.id);
    await api('POST', `/admin/users/${u.id}/admin`, { is_admin: !u.is_admin });
    if (u.id === state.user.id) { state.user = (await api('GET', '/me')).user; render(); }
    await loadAdmin(); toast(u.is_admin ? `${u.name} is no longer an admin` : `${u.name} is now an admin`);
  },
  'admin-delete': async (el) => {
    const u = byId(state.admin.users, el.dataset.id);
    if (!confirm(`Permanently delete ${u.name} (${u.email}) and all of their ${u.invoice_count} invoice(s)? This can't be undone.`)) return;
    await api('DELETE', `/admin/users/${u.id}`); await loadAdmin(); toast('User deleted');
  },
  import: () => importDialog(),
  demo: async () => { await api('POST', '/demo'); await refresh(); toast('Sample data loaded - explore!'); },
  'copy-reminder': async () => { const f = $('form[data-form=reminder]'); await navigator.clipboard.writeText(`Subject: ${f.subject.value}\n\n${f.body.value}`); toast('Copied to clipboard'); },
  'mailto-reminder': () => { const f = $('form[data-form=reminder]'); location.href = `mailto:${encodeURIComponent(f.to.value)}?subject=${encodeURIComponent(f.subject.value)}&body=${encodeURIComponent(f.body.value)}`; },
  'delete-account': () => openModal(`<h2>Delete your account?</h2><form data-form="deleteaccount"><div class="err" hidden role="alert"></div><p>This permanently deletes everything. Enter your password to confirm.</p><label>Password<input name="password" type="password" autocomplete="current-password" required></label><div class="foot"><button type="button" class="btn" data-act="close">Cancel</button><button class="btn danger">Delete everything</button></div></form>`),
};

document.addEventListener('click', guard(async (e) => {
  const mode = e.target.closest('[data-mode]');
  if (mode) { state.authMode = mode.dataset.mode; history.replaceState(null, '', '#/' + state.authMode); return renderAuth(); }
  const flt = e.target.closest('[data-filter]');
  if (flt) { state.filter = flt.dataset.filter; if (currentRoute() !== 'invoices') location.hash = '#/invoices'; else renderView(); return; }
  const el = e.target.closest('[data-act]');
  if (el) { e.preventDefault(); await actions[el.dataset.act]?.(el); }
}));

document.addEventListener('change', (e) => {
  if (e.target.id === 'clientsel') $('#newclient').hidden = e.target.value !== '__new';
  if (e.target.id === 'tonesel') { const id = Number($('form[data-form=reminder]').dataset.id); openReminder(id, e.target.value).catch((x) => toast(x.message, true)); }
  if (e.target.id === 'csvfile') { const file = e.target.files[0]; if (file) file.text().then((t) => { $('form[data-form=import] textarea[name=csv]').value = t; }); }
});
document.addEventListener('input', (e) => {
  if (e.target.id === 'search') { state.q = e.target.value; const pos = e.target.selectionStart; renderView(); const s = $('#search'); s.focus(); s.setSelectionRange(pos, pos); }
});
function afterRender() { /* hook for future per-view setup */ }

boot();
