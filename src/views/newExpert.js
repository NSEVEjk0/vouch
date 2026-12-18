import { api } from '../lib/api.js';
import { esc } from '../lib/ui.js';

export async function renderNewExpert(root) {
  root.innerHTML = `
  <section class="wrap section narrow">
    <a class="back-link" href="#/">← Home</a>
    <div class="page-head">
      <div class="eyebrow">FOR EXPERTS</div>
      <h1>Create your Vouch page.</h1>
      <p>Publish a price, a reply window and a bond. Askers get a guaranteed reply or their money back plus your bond. You keep the inbox you already have — share this page as your bio link or pin it.</p>
    </div>
    <div class="form-card wide-card">
      <form id="new-expert-form" class="form">
        <div class="two-col">
          <div>
            <label for="name">Your name</label>
            <input id="name" required maxlength="80" placeholder="e.g. Priya Shah" />
          </div>
          <div>
            <label for="handle">Vouch handle <span class="optional">(optional)</span></label>
            <input id="handle" maxlength="32" pattern="[a-zA-Z0-9-]*" placeholder="priya" />
          </div>
        </div>
        <label for="role">What you do</label>
        <input id="role" maxlength="120" placeholder="e.g. Fractional CFO for seed-stage startups" />
        <label for="bio">Short bio</label>
        <textarea id="bio" rows="4" maxlength="600" placeholder="What kind of questions you answer, and what an asker should expect."></textarea>
        <div class="three-col">
          <div>
            <label for="priceUnits">Price per reply (Fibt)</label>
            <input id="priceUnits" type="number" min="1" max="10" step="1" value="2" required />
          </div>
          <div>
            <label for="replyWindowSeconds">Reply window (seconds)</label>
            <input id="replyWindowSeconds" type="number" min="10" max="604800" step="1" value="300" required />
          </div>
          <div>
            <label for="bondUnits">Bond at stake (Fibt)</label>
            <input id="bondUnits" type="number" min="1" max="20" step="1" value="3" required />
          </div>
        </div>
        <p class="form-fine">Testnet demo: prices and bonds are Fibt (testnet CKB) with no real-money value. The bond is paid from the operator-backed testnet reserve on the expert node when a response is missed or a committed reply key is withheld. Set a short reply window (e.g. 60–120s) if you want visitors to be able to watch a real expiry.</p>
        <button type="submit" class="btn btn-dark btn-lg" id="new-expert-submit"><span>Create Vouch page</span></button>
      </form>
      <div id="new-expert-error" class="inline-error hidden"></div>
    </div>
  </section>`;
  const form = document.getElementById('new-expert-form');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('new-expert-error');
    errEl.classList.add('hidden');
    const btn = document.getElementById('new-expert-submit');
    btn.disabled = true;
    btn.querySelector('span').textContent = 'Creating page…';
    try {
      const res = await api('/api/experts', {
        method: 'POST',
        body: {
          name: document.getElementById('name').value.trim(),
          handle: document.getElementById('handle').value.trim(),
          role: document.getElementById('role').value.trim() || 'Independent expert',
          bio: document.getElementById('bio').value.trim(),
          priceUnits: Number(document.getElementById('priceUnits').value),
          replyWindowSeconds: Number(document.getElementById('replyWindowSeconds').value),
          bondUnits: Number(document.getElementById('bondUnits').value),
        },
      });
      location.hash = `#/ask/${res.expert.handle}`;
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove('hidden');
      btn.disabled = false;
      btn.querySelector('span').textContent = 'Create Vouch page';
    }
  });
}
