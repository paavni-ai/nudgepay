const btn = document.getElementById('claim');
if (btn) {
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    const msg = document.getElementById('claim-msg');
    try {
      const r = await fetch(`/api/public/${btn.dataset.token}/claim`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      if (!r.ok) throw new Error();
      btn.hidden = true;
      msg.textContent = 'Thanks! The sender has been notified and will confirm once the funds arrive.';
    } catch {
      btn.disabled = false;
      msg.textContent = 'Something went wrong - please try again.';
    }
  });
}
