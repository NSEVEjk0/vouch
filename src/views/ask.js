import { api } from '../lib/api.js';
import { esc, saveLocal } from '../lib/ui.js';
import { newSecret, sha256Hex } from '../lib/crypto.js';

export async function renderAsk(root, handle) {
  root.innerHTML = `<div class="loading-block"><span class="spinner"></span>Loading expert…</div>`;
  let expert;
  try {
    ({ expert } = await api(`/api/experts/${encodeURIComponent(handle)}`));
  } catch (err) {
    root.innerHTML = `<section class="wrap section"><div class="error-box"><h2>Expert not found</h2><p>${esc(err.message)}</p><a class="btn btn-dark" href="#/">Browse experts</a></div></section>`;
    return;
  }
  const first = expert.name.split(' ')[0];
  const windowLabel = expert.replyWindowSeconds >= 3600 ? `${Math.round(expert.replyWindowSeconds / 3600)} hour${expert.replyWindowSeconds >= 7200 ? 's' : ''}` : `${expert.replyWindowSeconds} seconds`;
  root.innerHTML = `
  <section class="wrap section ask-layout">
    <div class="ask-profile">
      <a class="back-link" href="#/">← All experts</a>
      <div class="expert-top big">
        <div class="avatar lg" style="background:${esc(expert.color)}">${esc(expert.initials)}</div>
        <div>
          <h1>${esc(expert.name)}</h1>
          <p class="expert-role">${esc(expert.role)}</p>
        </div>
      </div>
      <p class="ask-bio">${esc(expert.bio)}</p>
      <div class="expert-stats wide">
        <span>${expert.stats.completed} settled replies</span>
        <span>${expert.stats.onTimeRate == null ? 'No reply data yet' : `${Math.round(expert.stats.onTimeRate * 100)}% on time`}</span>
        <span>${expert.stats.ghosted} ghost${expert.stats.ghosted === 1 ? '' : 's'}</span>
        <span>${expert.stats.slashedUnits} Fibt slashed</span>
      </div>
      <div class="assurance-card">
        <h3>How your money is protected</h3>
        <ul class="check-list">
          <li><i class="tick"></i><span><b>Your secret, your release.</b> Your browser creates R and keeps it. Only revealing R can release the payment.</span></li>
          <li><i class="tick"></i><span><b>Sealed before you pay.</b> You reveal R only after the expert publishes a signed commitment to an encrypted reply.</span></li>
          <li><i class="tick"></i><span><b>Ghost = automatic refund.</b> If no reply is sealed within ${esc(windowLabel.toLowerCase())}, the hold cancels itself and ${expert.bondUnits} Fibt of the expert’s bond pays you.</span></li>
          <li><i class="tick"></i><span><b>No custodian.</b> Vouch never holds your funds; the Fiber hold invoice encumbers them in your channel.</span></li>
        </ul>
      </div>
    </div>
    <div class="ask-form-card">
      <div class="form-eyebrow">ASK ${esc(first.toUpperCase())}</div>
      <h2>Write your brief.</h2>
      <p class="form-sub">One concrete question. The expert sees it as soon as your hold is paid.</p>
      <form id="ask-form" class="form">
        <label for="brief">Your brief</label>
        <textarea id="brief" name="brief" rows="7" maxlength="2000" required minlength="10" placeholder="Example: We’re launching a paid API and want to bill per call on Fiber. What pricing and metering mistakes should we avoid in the first month?"></textarea>
        <div class="char-row"><span id="char-count">0 / 2000</span><span>Visible only to the expert</span></div>
        <label for="asker-label">Your name or handle <span class="optional">(optional)</span></label>
        <input id="asker-label" name="asker-label" maxlength="60" placeholder="e.g. @founder_ada" />
        <div class="price-box">
          <div><span>Reply price</span><b>${expert.priceUnits} Fibt</b></div>
          <div><span>Reply window</span><b>${esc(windowLabel)}</b></div>
          <div><span>Bond if ghosted</span><b>${expert.bondUnits} Fibt</b></div>
        </div>
        <button type="submit" class="btn btn-dark btn-lg btn-full" id="ask-submit"><span>Create hold request · ${expert.priceUnits} Fibt</span></button>
        <p class="form-fine">No payment yet — next you’ll see the hold invoice. Your secret <code>R</code> is generated and kept in this browser before anything is sent. Testnet demo: Fibt has no real-money value.</p>
      </form>
      <div id="ask-error" class="inline-error hidden"></div>
    </div>
  </section>`;

  const form = document.getElementById('ask-form');
  const brief = document.getElementById('brief');
  const counter = document.getElementById('char-count');
  brief.addEventListener('input', () => { counter.textContent = `${brief.value.length} / 2000`; });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('ask-error');
    errEl.classList.add('hidden');
    const btn = document.getElementById('ask-submit');
    btn.disabled = true;
    btn.querySelector('span').textContent = 'Creating hold invoice…';
    try {
      const R = newSecret();
      const H = await sha256Hex(R);
      const res = await api('/api/requests', {
        method: 'POST',
        body: {
          expertHandle: expert.handle,
          brief: brief.value.trim(),
          askerLabel: document.getElementById('asker-label').value.trim() || null,
          paymentHash: H,
        },
      });
      saveLocal(`vouch:r:${res.request.id}`, R);
      location.hash = `#/r/${res.request.id}`;
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove('hidden');
      btn.disabled = false;
      btn.querySelector('span').textContent = `Create hold request · ${expert.priceUnits} Fibt`;
    }
  });
}
