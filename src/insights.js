import { addDays, clamp, daysBetween, today } from './util.js';
import { suggestTone } from './reminders.js';

/** Add computed fields (status, lateness, late fee, suggested tone) to an invoice row. */
export function decorate(row, now = today()) {
  const open = !row.paid_date;
  const daysUntilDue = daysBetween(now, row.due_date);
  const daysOverdue = open ? Math.max(0, -daysUntilDue) : 0;
  let status = 'paid';
  if (open) status = daysOverdue > 0 ? 'overdue' : daysUntilDue <= 3 ? 'due_soon' : 'upcoming';
  const lateFee = open && daysOverdue > 0 ? Math.round((row.amount_cents * (row.late_fee_pct / 100) * daysOverdue) / 30) : 0;
  return {
    ...row,
    status,
    days_until_due: daysUntilDue,
    days_overdue: daysOverdue,
    late_fee_cents: lateFee,
    total_due_cents: open ? row.amount_cents + lateFee : row.amount_cents,
    suggested_tone: suggestTone(open ? (daysUntilDue >= 0 ? 0 : daysOverdue) : 0),
    client_claims_paid: open && !!row.claimed_at,
  };
}

export function listInvoices(db, userId, now = today()) {
  return db.prepare(`
    SELECT i.*, c.name AS client_name, c.email AS client_email,
      (SELECT COUNT(*) FROM reminders r WHERE r.invoice_id = i.id) AS reminders_count,
      (SELECT MAX(sent_at) FROM reminders r WHERE r.invoice_id = i.id) AS last_reminder_at
    FROM invoices i JOIN clients c ON c.id = i.client_id
    WHERE i.user_id = ? ORDER BY i.due_date DESC, i.id DESC`).all(userId).map((r) => decorate(r, now));
}

/**
 * Per-client payment behaviour learned from their paid invoices.
 * Reliability score 0-100 = 100, minus 2.5 pts per day of average lateness, minus up to 20 pts for
 * how often they miss the due date. (3 days late is a minor ding; 30+ days late is near zero.)
 */
export function clientStats(db, userId) {
  const rows = db.prepare(`SELECT client_id, due_date, paid_date FROM invoices WHERE user_id = ? AND paid_date IS NOT NULL`).all(userId);
  const by = new Map();
  for (const r of rows) {
    const late = Math.max(0, daysBetween(r.due_date, r.paid_date));
    const s = by.get(r.client_id) || { paid_count: 0, on_time: 0, late_sum: 0 };
    s.paid_count++;
    if (late === 0) s.on_time++;
    s.late_sum += late;
    by.set(r.client_id, s);
  }
  const out = new Map();
  for (const [id, s] of by) {
    const avgLate = s.late_sum / s.paid_count;
    const onTimeRate = s.on_time / s.paid_count;
    out.set(id, {
      paid_count: s.paid_count,
      on_time_rate: Math.round(onTimeRate * 100),
      avg_days_late: Math.round(avgLate * 10) / 10,
      score: clamp(Math.round(100 - avgLate * 2.5 - (1 - onTimeRate) * 20), 0, 100),
    });
  }
  return out;
}

export function scoreLabel(score) {
  if (score == null) return 'new';
  return score >= 85 ? 'great' : score >= 60 ? 'ok' : 'risky';
}

/**
 * Cash-flow forecast: for every open invoice, predict the pay date as
 * due date + that client's typical lateness (7 days if we have no history),
 * then bucket the expected cash into the next 8 weeks.
 */
export function forecast(openInvoices, stats, now = today(), weeks = 8) {
  const buckets = Array.from({ length: weeks }, (_, i) => ({ week_start: addDays(now, i * 7), cents: 0, count: 0 }));
  let later = { cents: 0, count: 0 };
  for (const inv of openInvoices) {
    const st = stats.get(inv.client_id);
    const delay = st ? Math.round(st.avg_days_late) : 7;
    let expected = addDays(inv.due_date, delay);
    if (expected < now) expected = addDays(now, 7); // already later than usual -> assume next week
    const idx = Math.floor(daysBetween(now, expected) / 7);
    const target = idx >= weeks ? later : buckets[idx];
    target.cents += inv.total_due_cents;
    target.count++;
  }
  return { weeks: buckets, later };
}

export function dashboard(db, userId, now = today()) {
  const invoices = listInvoices(db, userId, now);
  const stats = clientStats(db, userId);
  const open = invoices.filter((i) => i.status !== 'paid');
  const overdue = open.filter((i) => i.status === 'overdue');
  const paid = invoices.filter((i) => i.status === 'paid');
  const sum = (a, k) => a.reduce((t, i) => t + i[k], 0);

  const collected30 = paid.filter((i) => daysBetween(i.paid_date, now) <= 30 && daysBetween(i.paid_date, now) >= 0);
  const daysToPay = paid.map((i) => daysBetween(i.issue_date, i.paid_date)).filter((d) => d >= 0);
  const onTime = paid.filter((i) => i.paid_date <= i.due_date).length;

  // "Today's chase list": who to nudge now, biggest money x lateness first, skipping anyone nudged in the last 3 days.
  const chase = open
    .filter((i) => (i.days_overdue > 0 || i.days_until_due <= 2) && !i.client_claims_paid)
    .filter((i) => !i.last_reminder_at || daysBetween(i.last_reminder_at.slice(0, 10), now) >= 3)
    .map((i) => ({ ...i, priority: i.total_due_cents * (1 + i.days_overdue / 30) }))
    .sort((a, b) => b.priority - a.priority)
    .slice(0, 8);

  return {
    today: now,
    outstanding_cents: sum(open, 'total_due_cents'),
    overdue_cents: sum(overdue, 'total_due_cents'),
    overdue_count: overdue.length,
    open_count: open.length,
    collected_30d_cents: sum(collected30, 'amount_cents'),
    avg_days_to_pay: daysToPay.length ? Math.round(daysToPay.reduce((a, b) => a + b, 0) / daysToPay.length) : null,
    on_time_rate: paid.length ? Math.round((onTime / paid.length) * 100) : null,
    claimed: open.filter((i) => i.client_claims_paid).length,
    invoice_count: invoices.length,
    forecast: forecast(open, stats, now),
    chase,
  };
}
