import { randomBytes } from 'node:crypto';
import { addDays, today } from './util.js';
import { tx } from './db.js';

// name, email, typical days late when paying, [invoices: description, dollars, issuedDaysAgo, termsDays, state]
// state: 'paid' (paid after `late` days) | 'open'
const CLIENTS = [
  { name: 'Brightside Dental', email: 'accounts@brightside.example', late: 0 },
  { name: 'Harbour Cafe Group', email: 'ap@harbourcafe.example', late: 9 },
  { name: 'Kestrel Logistics', email: 'finance@kestrel.example', late: 24 },
  { name: 'Mia Tran (Studio M)', email: 'mia@studiom.example', late: 3 },
  { name: 'Summit Fitness', email: 'billing@summitfit.example', late: 14 },
];

const PLAN = [
  // paid history (builds reliability scores)
  [0, 'Website refresh', 2400, 120, 14, 'paid'], [0, 'Monthly care plan', 450, 90, 14, 'paid'], [0, 'Monthly care plan', 450, 60, 14, 'paid'],
  [1, 'Menu design', 900, 110, 14, 'paid'], [1, 'Social media pack', 600, 70, 14, 'paid'],
  [2, 'Route dashboard build', 5200, 130, 30, 'paid'], [2, 'Data cleanup', 1800, 85, 30, 'paid'],
  [3, 'Logo + brand kit', 1500, 75, 7, 'paid'], [3, 'Packaging mockups', 700, 40, 7, 'paid'],
  [4, 'Class booking page', 1300, 100, 14, 'paid'],
  // open invoices (variety of lateness)
  [2, 'Quarterly analytics report', 4800, 70, 30, 'open'],
  [4, 'Landing page copy', 950, 45, 14, 'open'],
  [1, 'Summer menu refresh', 1250, 32, 14, 'open'],
  [3, 'Instagram templates', 540, 18, 7, 'open'],
  [0, 'Monthly care plan', 450, 16, 14, 'open'],
  [1, 'Event flyers', 380, 8, 14, 'open'],
  [4, 'SEO audit', 2100, 5, 14, 'open'],
  [2, 'Support retainer', 3000, 3, 30, 'open'],
];

export function seedDemo(db, user) {
  const now = today();
  return tx(db, () => {
    const ins = db.prepare('INSERT INTO clients (user_id, name, email) VALUES (?, ?, ?)');
    const ids = CLIENTS.map((c) => Number(ins.run(user.id, c.name, c.email).lastInsertRowid));
    const insInv = db.prepare(`INSERT INTO invoices
      (user_id, client_id, number, description, amount_cents, issue_date, due_date, paid_date, late_fee_pct, public_token)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    // oldest first so invoice numbers ascend with time
    const plan = [...PLAN].sort((a, b) => b[3] - a[3]);
    const start = db.prepare('SELECT COUNT(*) AS n FROM invoices WHERE user_id = ?').get(user.id).n;
    plan.forEach(([ci, desc, dollars, daysAgo, terms, state], k) => {
      const issue = addDays(now, -daysAgo);
      const due = addDays(issue, terms);
      const paid = state === 'paid' ? addDays(due, CLIENTS[ci].late) : null;
      const number = `INV-${String(start + k + 1).padStart(4, '0')}`;
      insInv.run(user.id, ids[ci], number, desc, dollars * 100, issue, due, paid, user.late_fee_pct || 0, randomBytes(16).toString('hex'));
    });
    return { clients: ids.length, invoices: plan.length };
  });
}
