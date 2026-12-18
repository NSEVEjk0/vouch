export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function shortHash(h, head = 10, tail = 6) {
  if (!h) return '—';
  const s = String(h);
  if (s.length <= head + tail + 2) return s;
  return `${s.slice(0, head)}…${s.slice(-tail)}`;
}

export function fmtTime(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function fmtClock(ms) {
  if (ms == null) return '—';
  const s = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, '0')}`;
}

export function fmtDuration(ms) {
  if (ms == null) return '—';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}m ${s % 60}s`;
}

export function shannons(n) {
  if (n == null) return '—';
  const units = Number(n) / 1e8;
  return `${units.toLocaleString(undefined, { maximumFractionDigits: 4 })} Fibt`;
}

export function statusLabel(r) {
  if (!r) return '—';
  switch (r.status) {
    case 'awaiting_payment': return 'Waiting for payment';
    case 'held': return 'Funds held';
    case 'sealed': return 'Reply sealed';
    case 'settled': return r.releasedK ? 'Reply unlocked' : 'Settled · key pending';
    case 'cancelled': return r.cancelReason === 'ghost_deadline' ? 'Cancelled · bond slashed' : 'Cancelled · funds returned';
    case 'expired_unpaid': return 'Invoice expired';
    default: return r.status;
  }
}

export function statusClass(r) {
  if (!r) return 'pill';
  if (r.status === 'settled') return r.releasedK ? 'pill pill-good' : 'pill pill-info';
  if (r.status === 'sealed') return 'pill pill-info';
  if (r.status === 'held') return 'pill pill-warn';
  if (r.status === 'cancelled' && r.cancelReason === 'ghost_deadline') return 'pill pill-slash';
  if (r.status === 'awaiting_payment') return 'pill pill-muted';
  return 'pill pill-muted';
}

export function copyText(text, label = 'Copied') {
  navigator.clipboard?.writeText(String(text)).then(() => toast(label)).catch(() => toast('Copy failed'));
}

let toastTimer = null;
export function toast(msg, isError = false) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.remove('hidden');
  el.classList.toggle('toast-error', isError);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 3200);
}

export function copyButton(text, label = 'Copy') {
  return `<button type="button" class="copy-btn" data-copy="${esc(text)}">${esc(label)}</button>`;
}

export function bindCopyButtons(root = document) {
  root.querySelectorAll('[data-copy]').forEach((btn) => {
    if (btn.dataset.bound) return;
    btn.dataset.bound = '1';
    btn.addEventListener('click', () => copyText(btn.dataset.copy, 'Copied to clipboard'));
  });
}

export function loadLocal(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}
export function saveLocal(key, val) {
  try { localStorage.setItem(key, val); } catch { /* ignore */ }
}
export function removeLocal(key) {
  try { localStorage.removeItem(key); } catch { /* ignore */ }
}
