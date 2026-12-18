import { api } from '../lib/api.js';
import { esc, shortHash, statusLabel, statusClass, fmtTime } from '../lib/ui.js';

const lifecycle = [
  ['01', 'Open', 'Hold invoice issued on H = SHA-256(R). The expert can’t settle it — the preimage isn’t theirs.'],
  ['02', 'Received', 'Asker’s payment is encumbered in a Fiber TLC. Funds are locked, not paid.'],
  ['03', 'Sealed', 'Expert publishes encrypted reply C + a signed commitment. R is still secret.'],
  ['04', 'Revealed', 'Asker reveals R → settle_invoice moves funds in the same beat.'],
  ['05', 'Unlocked', 'Expert releases key K; the reply decrypts and every check verifies in the asker’s browser.'],
];

export async function renderHome(root) {
  root.innerHTML = `<div class="loading-block"><span class="spinner"></span>Loading Vouch…</div>`;
  let experts = [];
  let latest = null;
  let counts = null;
  try {
    const [exp, reqs, proof] = await Promise.all([
      api('/api/experts'),
      api('/api/requests').catch(() => ({ requests: [] })),
      api('/api/proof').catch(() => null),
    ]);
    experts = exp.experts || [];
    latest = reqs.requests?.[0] || null;
    counts = proof?.counts || null;
  } catch (err) {
    root.innerHTML = `<section class="wrap section"><div class="error-box"><h2>Gateway unreachable</h2><p>${esc(err.message)}</p><p>Start the gateway with <code>npm run gateway</code> and reload.</p></div></section>`;
    return;
  }
  const heroExpert = experts.find((e) => e.handle === 'nadia') || experts[0];
  const docket = latest ? `
    <div class="docket-head">
      <div>
        <div class="docket-eyebrow">LATEST LIVE REQUEST</div>
        <div class="docket-id mono">${esc(latest.id)}</div>
      </div>
      <span class="${statusClass(latest)}">${esc(statusLabel(latest))}</span>
    </div>
    <div class="docket-rows">
      <div class="docket-row"><span>Expert</span><b>@${esc(latest.expertHandle)}</b></div>
      <div class="docket-row"><span>Price</span><b>${latest.priceUnits} Fibt</b></div>
      <div class="docket-row"><span>Payment hash H</span><code class="mono">${esc(shortHash(latest.paymentHash, 12, 8))}</code></div>
      <div class="docket-row"><span>Invoice</span><span class="state-chip">${esc(latest.invoiceStatus || '—')}</span></div>
      <div class="docket-row"><span>Commitment</span><code class="mono">${latest.commitment ? esc(shortHash(latest.commitment.ciphertextHash, 12, 8)) : '— not sealed yet'}</code></div>
      <div class="docket-row"><span>Settlement</span><span class="state-chip ${latest.status === 'settled' ? 'good' : latest.bondSlashed ? 'slash' : ''}">${latest.status === 'settled' ? 'settle_invoice · Paid' : latest.bondSlashed ? 'cancel_invoice · bond paid' : esc(statusLabel(latest))}</span></div>
      ${latest.bondSlashed && latest.bondSlash ? `<div class="docket-row"><span>Bond payout</span><code class="mono">${esc(shortHash(latest.bondSlash.paymentHash, 12, 8))}</code></div>` : ''}
    </div>
    <a class="docket-link" href="#/r/${esc(latest.id)}">Open this request →</a>
  ` : `
    <div class="docket-head"><div><div class="docket-eyebrow">HOLD DOCKET</div><div class="docket-id mono">req_···</div></div><span class="pill pill-muted">No requests yet</span></div>
    <div class="docket-rows">
      ${lifecycle.map(([n, s, d]) => `<div class="docket-row"><span>${n} · ${s}</span><b class="docket-soft">${esc(d.split('.')[0])}</b></div>`).join('')}
    </div>
    <a class="docket-link" href="#/ask/${esc(heroExpert?.handle || 'nadia')}">Create the first one →</a>
  `;

  root.innerHTML = `
  <section class="hero">
    <div class="hero-left">
      <div class="eyebrow"><span class="eyebrow-line"></span>PAID REPLIES · SETTLED ON FIBER</div>
      <h1>Get paid for the answers you already give.<br><em>Guaranteed.</em></h1>
      <p class="hero-lede">Vouch is a hold-invoice guarantee for paid replies. The asker’s money stays locked in their own Fiber channel until the expert seals a reply — and only the asker’s secret can release it. Ghost, and the hold cancels itself while the expert’s bond pays the asker.</p>
      <div class="hero-ctas">
        ${heroExpert ? `<a class="btn btn-dark btn-lg" href="#/ask/${esc(heroExpert.handle)}">Ask ${esc(heroExpert.name.split(' ')[0])} · ${heroExpert.priceUnits} Fibt</a>` : ''}
        <a class="btn btn-outline btn-lg" href="#/proof">See the live proof <span aria-hidden="true">→</span></a>
      </div>
      <ul class="hero-proof-list">
        <li><i class="tick"></i>Real hold invoices on <b>CKB Pudge</b></li>
        <li><i class="tick"></i>Funds move only on reveal</li>
        <li><i class="tick"></i>Ghost → auto-cancel + bond payout</li>
      </ul>
    </div>
    <div class="hero-right">
      <div class="docket">${docket}</div>
      <div class="docket-caption">Every row is a real Fiber RPC state from the live gateway. <a href="#/proof">Inspect the raw proof →</a></div>
    </div>
  </section>

  <section class="strip">
    <div class="wrap strip-inner">
      <div class="strip-item"><strong>${counts ? counts.settled : '—'}</strong><span>settled replies proven on Pudge</span></div>
      <div class="strip-item"><strong>${counts ? counts.cancelledGhost : '—'}</strong><span>ghost holds cancelled by real expiry</span></div>
      <div class="strip-item"><strong>${counts ? counts.slashed : '—'}</strong><span>bond payouts sent in real keysends</span></div>
      <div class="strip-item"><strong>0</strong><span>custodians holding your money</span></div>
    </div>
  </section>

  <section class="wrap section">
    <div class="section-head">
      <div class="eyebrow">THE PAYMENT PROBLEM</div>
      <h2>Paid advice has a payment problem:<br>you pay first and hope.</h2>
      <p>Card pre-authorizations are fee-heavy and can’t cancel for free. Payment links take the money in one shot. Paid-AMA tools keep the preimage on the server and trust the host to click “answered”. A database flag is not a guarantee.</p>
    </div>
    <div class="three-grid">
      <article class="feature-card">
        <div class="card-num">01</div>
        <h3>Lock</h3>
        <p>The asker’s browser generates a random secret <code>R</code> and sends only <code>H = SHA-256(R)</code>. The gateway creates a Fiber hold invoice on <code>H</code>. When the payment arrives, the funds sit in the asker’s channel — the expert’s spendable balance does not move.</p>
        <div class="card-mono">new_invoice · payment_hash = H · hash_algorithm = sha256</div>
      </article>
      <article class="feature-card">
        <div class="card-num">02</div>
        <h3>Seal</h3>
        <p>The expert writes the reply. Their browser generates a fresh key <code>K</code>, encrypts the reply with AES-256-GCM, and publishes only ciphertext <code>C</code> plus <code>H<sub>K</sub></code>. The gateway signs a commitment to both. <code>R</code> is still secret.</p>
        <div class="card-mono">C = AES-GCM(HKDF(K), reply) · commitment = ECDSA(C, H_K)</div>
      </article>
      <article class="feature-card">
        <div class="card-num">03</div>
        <h3>Reveal</h3>
        <p>The asker reveals <code>R</code>. The gateway checks <code>SHA-256(R) = H</code> and calls <code>settle_invoice(H, R)</code>. Funds move and the reply decrypts in the same beat. If the expert never seals before the window closes, <code>cancel_invoice(H)</code> returns the funds and the bond pays the asker.</p>
        <div class="card-mono">settle_invoice(H, R) → Paid · cancel_invoice(H) → Cancelled</div>
      </article>
    </div>
  </section>

  <section class="section section-dark">
    <div class="wrap">
      <div class="section-head light">
        <div class="eyebrow">THE GUARANTEE, TESTED</div>
        <h2>What happens when someone misbehaves?</h2>
        <p>The bond doesn’t enforce whether an answer is <em>good</em> — no script can judge that. It enforces that a committed, decryptable reply exists and is released. Here is the full failure matrix.</p>
      </div>
      <div class="three-grid dark-grid">
        <article class="dark-card">
          <div class="tag tag-slash">EXPERT GHOSTS</div>
          <h3>The hold cancels itself.</h3>
          <p>At the reply deadline the gateway calls <code>cancel_invoice(H)</code> on the <code>Received</code> hold. No reverse payment, no refund transaction — channel capacity snaps back. Then the expert’s bond is paid to the asker by a real <code>keysend</code>.</p>
        </article>
        <article class="dark-card">
          <div class="tag tag-slash">EXPERT WITHHOLDS K</div>
          <h3>Commitment + bond.</h3>
          <p>Settlement proves the asker paid; it doesn’t force the expert to hand over <code>K</code>. If <code>K</code> isn’t released after settlement, the asker claims the bond with one click — and the slash is a real payout.</p>
        </article>
        <article class="dark-card">
          <div class="tag tag-info">ASKER WITHHOLDS R</div>
          <h3>The hold can’t be settled — by anyone.</h3>
          <p>Neither the expert nor the gateway knows <code>R</code>. The hold cannot be settled without it, so it expires back to the asker. That’s the cost of buyer-held custody; reputation and (roadmap) request deposits protect the expert.</p>
        </article>
      </div>
    </div>
  </section>

  <section class="wrap section">
    <div class="section-head split-head">
      <div>
        <div class="eyebrow">EXPERTS ON VOUCH</div>
        <h2>Get paid for the answers you already give.</h2>
      </div>
      <a class="btn btn-outline" href="#/new">Create your Vouch page</a>
    </div>
    <div class="expert-grid">
      ${experts.map((e) => `
        <article class="expert-card">
          <div class="expert-top">
            <div class="avatar" style="background:${esc(e.color)}">${esc(e.initials)}</div>
            <div>
              <h3>${esc(e.name)}</h3>
              <p class="expert-role">${esc(e.role)}</p>
            </div>
          </div>
          <p class="expert-bio">${esc(e.bio)}</p>
          <div class="expert-terms">
            <div><span>Reply price</span><b>${e.priceUnits} Fibt</b></div>
            <div><span>Reply window</span><b>${e.replyWindowSeconds >= 3600 ? `${Math.round(e.replyWindowSeconds / 3600)}h` : `${e.replyWindowSeconds}s`}</b></div>
            <div><span>Bond at stake</span><b>${e.bondUnits} Fibt</b></div>
          </div>
          <div class="expert-stats">
            <span>${e.stats.completed} settled</span>
            <span>${e.stats.onTimeRate == null ? 'no reply data yet' : `${Math.round(e.stats.onTimeRate * 100)}% on time`}</span>
            <span>${e.stats.ghosted} ghost${e.stats.ghosted === 1 ? '' : 's'}</span>
            ${e.stats.slashedUnits ? `<span class="stat-slash">${e.stats.slashedUnits} Fibt slashed</span>` : ''}
          </div>
          <a class="btn btn-dark" href="#/ask/${esc(e.handle)}">Ask ${esc(e.name.split(' ')[0])} →</a>
        </article>
      `).join('')}
    </div>
  </section>

  <section class="wrap section">
    <div class="cta-banner">
      <div>
        <div class="eyebrow">OPEN VERIFICATION</div>
        <h2>Don’t trust the pitch. Check the hashes.</h2>
        <p>Every request publishes its hold invoice, signed commitment, preimage, settle/cancel RPC calls, channel balance deltas and bond payout hash on the live proof page.</p>
      </div>
      <div class="cta-actions">
        <a class="btn btn-dark btn-lg" href="#/proof">Open live proof</a>
        <a class="btn btn-outline btn-lg" href="#/how">Read the protocol</a>
      </div>
    </div>
  </section>
  `;
}
