import { formatMoney, formatDate } from './util.js';

export const TONES = ['gentle', 'friendly', 'firm', 'final'];

/** Pick the right tone from how late the invoice is. */
export function suggestTone(daysOverdue) {
  if (daysOverdue <= 0) return 'gentle';
  if (daysOverdue <= 7) return 'friendly';
  if (daysOverdue <= 21) return 'firm';
  return 'final';
}

const firstName = (n) => String(n || '').trim().split(/\s+/)[0] || 'there';

/**
 * Build a reminder email. `inv` is a decorated invoice (see insights.decorate).
 * Never sends anything - the user reviews/edits it, then sends from their own mail app.
 */
export function buildReminder({ user, client, inv, tone, payUrl }) {
  const cur = user.currency;
  const amount = formatMoney(inv.amount_cents, cur);
  const due = formatDate(inv.due_date);
  const sig = `${user.name}${user.business ? `\n${user.business}` : ''}`;
  const hi = `Hi ${firstName(client.name)},`;
  const ref = `invoice ${inv.number}${inv.description ? ` (${inv.description})` : ''}`;
  const how = user.payment_instructions ? `\n\nHow to pay:\n${user.payment_instructions}` : '';
  const link = payUrl ? `\n\nYou can view the invoice and let me know once it's paid here:\n${payUrl}` : '';
  const od = inv.days_overdue;

  let subject, body;
  switch (tone) {
    case 'gentle':
      subject = `Friendly heads-up: invoice ${inv.number} ${od >= 0 && inv.days_until_due === 0 ? 'is due today' : `is due ${due}`}`;
      body = `${hi}\n\nJust a quick heads-up that ${ref} for ${amount} ${inv.days_until_due === 0 ? 'is due today' : `is due on ${due}`}.${how}${link}\n\nThanks so much - and let me know if you need anything from my side.\n\n${sig}`;
      break;
    case 'friendly':
      subject = `Quick reminder: invoice ${inv.number} (${amount})`;
      body = `${hi}\n\nHope you're well! A gentle nudge that ${ref} for ${amount} was due on ${due} and I can't see the payment on my end yet.\n\nIf it's already on its way, please ignore this - otherwise I'd really appreciate it if you could take a look this week.${how}${link}\n\nThanks!\n\n${sig}`;
      break;
    case 'firm':
      subject = `Overdue: invoice ${inv.number} - ${amount} (${od} days past due)`;
      body = `${hi}\n\nI'm following up on ${ref} for ${amount}, which was due on ${due} and is now ${od} days overdue. I haven't had a response to my earlier note.\n\nPlease arrange payment within the next 5 business days, or get in touch today if there's an issue I can help resolve.${inv.late_fee_cents > 0 ? `\n\nPlease note a late fee of ${formatMoney(inv.late_fee_cents, cur)} has accrued so far (${inv.late_fee_pct}% per month).` : ''}${how}${link}\n\nRegards,\n${sig}`;
      break;
    case 'final':
      subject = `FINAL NOTICE: invoice ${inv.number} - ${formatMoney(inv.total_due_cents, cur)} overdue ${od} days`;
      body = `${hi}\n\nThis is a final notice regarding ${ref}. The amount of ${amount} was due on ${due} and is now ${od} days overdue.${inv.late_fee_cents > 0 ? ` With accrued late fees of ${formatMoney(inv.late_fee_cents, cur)}, the total now owing is ${formatMoney(inv.total_due_cents, cur)}.` : ''}\n\nUnless payment is received (or a payment plan is agreed with me) within 7 days, I will have to consider further steps to recover the debt.\n\nI'd much prefer to resolve this directly - please reply today.${how}${link}\n\nRegards,\n${sig}`;
      break;
    default:
      throw new Error('Unknown tone');
  }
  return { tone, subject, body };
}
