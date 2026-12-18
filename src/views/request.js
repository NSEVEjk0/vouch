import { api } from '../lib/api.js';
import {
  esc, shortHash, fmtTime, fmtClock, fmtDuration, statusLabel, statusClass,
  copyButton, bindCopyButtons, loadLocal, saveLocal, removeLocal, toast, shannons,
} from '../lib/ui.js';
import {
  toHex, fromHex, sha256Hex, encryptReply, decryptReply, verifyCommitment,
} from '../lib/crypto.js';

function badge(ok, label) {
  return `<span class="verify-badge ${ok ? 'ok' : 'bad'}"><i>${ok ? '✓' : '✕'}</i>${esc(label)}</span>`;
}

function balLine(snap, side) {
  const b = snap?.[side];
  if (!b) return '—';
  return `local ${shannons(b.local_balance)} · remote ${shannons(b.remote_balance)} · held TLC ${shannons(side === 'payee' ? b.received_tlc_balance : b.offered_tlc_balance)}`;
}

function evidenceBlock(req) {
  const rpc = req.evidence?.rpc || [];
  const balances = req.evidence?.balances || [];
  return `
  <details class="evidence">
    <summary><span>Protocol evidence</span><span class="evidence-meta">${rpc.length} RPC call${rpc.length === 1 ? '' : 's'} · ${balances.length} balance snapshot${balances.length === 1 ? '' : 's'}</span></summary>
    <div class="evidence-inner">
      <h4>Channel balance snapshots (Pudge testnet · Fibt)</h4>
      ${balances.length ? balances.map((b) => `
        <div class="snap-row">
          <div class="snap-label">${esc(b.label)} <span class="snap-time">${esc(fmtTime(b.at))}</span></div>
          <div class="snap-vals">
            <div><b>Expert node</b> ${esc(balLine(b, 'payee'))}</div>
            <div><b>Asker/demo node</b> ${esc(balLine(b, 'payer'))}</div>
          </div>
        </div>`).join('') : '<p class="muted">No snapshots yet.</p>'}
      <h4>Raw RPC calls</h4>
      <div class="rpc-list">
        ${rpc.map((r) => `
          <div class="rpc-row">
            <div class="rpc-head"><span class="rpc-node">${esc(r.node)}</span><code class="mono">${esc(r.method)}</code><span class="rpc-time">${esc(fmtTime(r.at))}</span></div>
            <pre class="rpc-json">${esc(JSON.stringify({ params: r.params, result: r.result }, null, 1))}</pre>
          </div>`).join('')}
      </div>
      ${req.errors?.length ? `<h4>Gateway notes</h4><pre class="rpc-json">${esc(JSON.stringify(req.errors, null, 1))}</pre>` : ''}
    </div>
  </details>`;
}

function timeline(req) {
  const held = !!req.heldAt;
  const sealed = !!req.sealedAt;
  const settled = !!req.settledAt;
  const released = !!req.releasedK;
  const ghost = req.status === 'cancelled' && req.cancelReason === 'ghost_deadline';
  const dead = req.status === 'cancelled' || req.status === 'expired_unpaid';
  const cls = (done, active, failed) => failed ? 'failed' : done ? 'done' : active ? 'active' : '';
  const steps = [
    {
      title: 'Hold invoice created on H',
      cls: 'done',
      body: `Your browser generated <code>R</code> and sent only <code>H = SHA-256(R)</code>. The expert node issued a SHA-256 hold invoice — it has no preimage.`,
      meta: `H ${shortHash(req.paymentHash, 14, 10)} ${copyButton(req.paymentHash, 'Copy H')}`,
    },
    {
      title: 'Funds held — invoice Received',
      cls: cls(held, req.status === 'awaiting_payment', false),
      body: held
        ? `${req.priceUnits} Fibt is encumbered in your Fiber channel as a held TLC. The expert’s spendable balance has not changed.`
        : req.status === 'awaiting_payment'
          ? 'Waiting for payment. Once the invoice reaches Received, the reply window starts.'
          : 'No funds were ever held.',
      meta: held ? `held ${esc(fmtTime(req.heldAt))} · window ${fmtDuration(req.replyDeadlineAt - req.heldAt)}` : '',
    },
    {
      title: 'Expert seals encrypted reply',
      cls: cls(sealed, held && !sealed && !dead && req.status !== 'sealed', ghost || (dead && !sealed)),
      body: sealed
        ? `Ciphertext <code>C</code> and key hash <code>H<sub>K</sub></code> were published with a signed commitment before you reveal anything.`
        : ghost
          ? 'The reply window expired before the expert sealed a reply. The hold was cancelled automatically.'
          : req.status === 'held' || req.status === 'sealed'
            ? 'Waiting for the expert. If the window expires first, the hold cancels itself and the bond pays you.'
            : 'Not sealed.',
      meta: sealed ? `sealed ${esc(fmtTime(req.sealedAt))} · C ${shortHash(req.commitment?.ciphertextHash, 12, 8)}` : '',
    },
    {
      title: 'You reveal R — payment settled',
      cls: cls(settled, req.status === 'sealed', ghost || (dead && !settled && req.status === 'cancelled' && !ghost)),
      body: settled
        ? `<code>settle_invoice(H, R)</code> moved ${req.priceUnits} Fibt to the expert in the same beat. Your preimage is now public so anyone can verify <code>SHA-256(R) = H</code>.`
        : ghost
          ? 'Never settled. <code>cancel_invoice(H)</code> returned the funds to your channel with no reverse payment.'
          : req.status === 'sealed'
            ? 'The reply is sealed and signed. Reveal R to settle the payment and unlock it.'
            : 'Happens only after a reply commitment exists.',
      meta: settled ? `settled ${esc(fmtTime(req.settledAt))} · payment ${esc(req.payment?.status || 'Success')}` : (ghost ? `cancelled ${esc(fmtTime(req.cancelledAt))} · payment Failed / InvoiceCancelled` : ''),
    },
    {
      title: 'Expert releases K — reply unlocked',
      cls: cls(released, settled && !released, false),
      body: released
        ? 'The expert released K. Your browser verified SHA-256(K) = H_K, decrypted C, and checked the signed commitment.'
        : settled
          ? 'The payment is settled. Waiting for the expert to release reply key K; if it isn’t released after the grace period you can claim their bond.'
          : ghost
            ? 'No reply to unlock. The cancellation and bond payout are the remedy.'
            : 'Your reply will appear here after settlement and key release.',
      meta: released ? `key released ${esc(fmtTime(req.keyReleasedAt))}` : '',
    },
  ];
  return `<ol class="timeline">${steps.map((s, i) => `
    <li class="tl-step ${s.cls}">
      <div class="tl-marker">${s.cls === 'done' ? '✓' : s.cls === 'failed' ? '×' : i + 1}</div>
      <div class="tl-body">
        <h4>${esc(s.title)}</h4>
        <p>${s.body}</p>
        ${s.meta ? `<div class="tl-meta">${s.meta}</div>` : ''}
      </div>
    </li>`).join('')}</ol>`;
}

function sealedBlock(req) {
  if (!req.ciphertext || !req.commitment) return '';
  const c = req.commitment;
  const ct = req.ciphertext.ciphertextB64 || '';
  return `
  <div class="card cipher-card">
    <div class="card-top-row"><div class="card-eyebrow">SEALED REPLY · CIPHERTEXT</div><span class="sealed-chip">AES-256-GCM</span></div>
    <div class="cipher-preview mono">${esc(ct.slice(0, 140))}${ct.length > 140 ? '…' : ''}</div>
    <div class="cipher-meta">
      <span>${req.ciphertext.bytes} bytes</span>
      <span>IV ${esc(shortHash(req.ciphertext.ivB64, 8, 4))}</span>
      <span>committed ${esc(fmtTime(c.committedAt))}</span>
    </div>
    <div class="commit-grid">
      <div><span>Ciphertext hash</span><code class="mono">${esc(shortHash(c.ciphertextHash, 16, 10))}</code></div>
      <div><span>Key hash H<sub>K</sub> = SHA-256(K)</span><code class="mono">${esc(shortHash(c.hK, 16, 10))}</code></div>
      <div><span>Commitment signature</span><code class="mono">${esc(shortHash(c.signature, 16, 10))}</code></div>
      <div><span>Signer</span><code class="mono">${esc(shortHash(c.publicKeySpkiB64, 12, 6))}</code> <small>ECDSA P-256</small></div>
    </div>
    <div class="verify-row" id="commit-verify"><span class="verify-pending">Verifying commitment in your browser…</span></div>
  </div>`;
}

function actionPanel(req, expertView) {
  const c = req.computed || {};
  const expert = req.expert || {};
  if (!expertView) {
    if (req.status === 'awaiting_payment') {
      return `
      <div class="card action-card">
        <div class="card-eyebrow">PAYMENT REQUEST</div>
        <div class="amount-big">${req.priceUnits} <span>Fibt</span></div>
        <p class="action-copy">Pay this hold invoice to start the reply window. Your money is <b>locked, not sent</b> — the expert can only receive it when you reveal your secret R.</p>
        <button class="btn btn-dark btn-lg btn-full" id="pay-demo-btn"><span>Pay ${req.priceUnits} Fibt from testnet demo wallet</span></button>
        <p class="disclosure"><b>Testnet demo wallet:</b> a real Fiber payment on CKB Pudge from an operator-funded testnet node, clearly labelled so anyone can click through. No real-money value.</p>
        <details class="invoice-details">
          <summary>Pay from your own Fiber wallet instead</summary>
          <div class="invoice-hash mono" id="invoice-address">${esc(req.invoiceAddress)}</div>
          <button class="btn btn-outline btn-sm" id="copy-invoice-btn">Copy invoice</button>
          <p class="form-fine">Send this invoice from any Fiber wallet or <code>fnn-cli payment send_payment --invoice …</code>. The gateway polls <code>get_invoice</code> and starts the reply window the moment it reaches <code>Received</code>.</p>
        </details>
        <button class="link-btn danger" id="cancel-unpaid-btn">Cancel this request</button>
      </div>`;
    }
    if (req.status === 'held') {
      return `
      <div class="card action-card">
        <div class="card-eyebrow">FUNDS HELD · WAITING FOR REPLY</div>
        <div class="countdown" data-countdown-to="${req.replyDeadlineAt}">—</div>
        <p class="action-copy">Reply window remaining. ${req.priceUnits} Fibt is encumbered in your Fiber channel; ${expert.name || 'the expert'} must seal an encrypted reply before it closes.</p>
        <p class="form-fine">If the window closes with no sealed reply, the hold cancels itself and <b>${req.bondUnits} Fibt</b> of the expert’s bond is paid to you in a real Fiber keysend.</p>
        <a class="btn btn-outline btn-sm" href="#/r/${esc(req.id)}/expert">Open expert desk (demo: answer as ${esc(expert.name || 'expert')})</a>
        ${c.canCancel ? '<button class="link-btn danger" id="cancel-held-btn">Cancel &amp; return my funds</button>' : ''}
      </div>`;
    }
    if (req.status === 'sealed') {
      const localR = loadLocal(`vouch:r:${req.id}`);
      return `
      <div class="card action-card highlight-card">
        <div class="card-eyebrow">REPLY SEALED · YOUR MOVE</div>
        <h3 class="action-title">Reveal R to settle and unlock the reply.</h3>
        <p class="action-copy">First your browser verifies the signed commitment to the ciphertext. Then revealing <code>R</code> calls <code>settle_invoice(H, R)</code> and moves <b>${req.priceUnits} Fibt</b> to the expert.</p>
        ${localR
          ? `<div class="secret-line"><span>Your secret R</span><code class="mono">${esc(shortHash(localR, 14, 8))}</code><small>stored in this browser only</small></div>`
          : `<label for="manual-r">Paste your secret R <span class="optional">(this browser doesn’t have it)</span></label><input id="manual-r" class="mono-input" placeholder="0x… 64 hex chars" autocomplete="off" />`}
        <button class="btn btn-dark btn-lg btn-full" id="reveal-btn"><span>Reveal R &amp; settle ${req.priceUnits} Fibt</span></button>
        <p class="form-fine">Revealing is final: the preimage becomes public and the payment settles. Don’t reveal unless the commitment above verifies.</p>
      </div>`;
    }
    if (req.status === 'settled' && !req.releasedK) {
      const localK = loadLocal(`vouch:k:${req.id}`);
      const eligibleAt = req.keyClaimEligibleAt;
      return `
      <div class="card action-card">
        <div class="card-eyebrow">PAYMENT SETTLED · KEY PENDING</div>
        <h3 class="action-title">${req.priceUnits} Fibt moved to the expert.</h3>
        <p class="action-copy">The reply is still ciphertext until the expert releases key <code>K</code> from their desk.</p>
        ${localK ? `
          <button class="btn btn-dark btn-lg btn-full" id="release-local-btn"><span>Demo shortcut: release K from this device</span></button>
          <p class="form-fine">Same-browser demo: the expert key K was created here, so you can release it as the expert after settlement. In a real two-device flow the expert presses release on their own desk.</p>
        ` : `
          <p class="notice-box">Waiting for the expert to release <code>K</code>. <a href="#/r/${esc(req.id)}/expert">Open the expert desk</a> to release it from the sealing device.</p>
        `}
        ${eligibleAt ? `<div class="grace-line" data-claim-countdown="${eligibleAt}">—</div>
        <button class="btn btn-outline btn-sm btn-full hidden" id="claim-bond-btn"><span>Claim ${req.bondUnits} Fibt bond — key withheld</span></button>` : ''}
      </div>`;
    }
    if (req.status === 'settled' && req.releasedK) {
      return `
      <div class="card action-card success-card">
        <div class="card-eyebrow">COMPLETE</div>
        <h3 class="action-title">Reply unlocked. Payment settled.</h3>
        <p class="action-copy">${req.priceUnits} Fibt is with the expert. Key K matched the commitment and the reply decrypted in this browser.</p>
        <a class="btn btn-outline btn-sm btn-full" href="#/proof">See full proof trail</a>
      </div>`;
    }
    if (req.status === 'cancelled') {
      const ghost = req.cancelReason === 'ghost_deadline';
      const slash = req.bondSlash;
      return `
      <div class="card action-card ${ghost ? 'slash-card' : ''}">
        <div class="card-eyebrow">${ghost ? 'GHOSTED · HOLD CANCELLED' : 'CANCELLED'}</div>
        <h3 class="action-title">${ghost ? `Your ${req.priceUnits} Fibt came back automatically.` : 'Hold returned to your channel.'}</h3>
        ${ghost ? `<p class="action-copy">The reply window expired with no sealed reply. <code>cancel_invoice(H)</code> released the held TLC — no reverse payment, no refund transaction. The expert’s bond pays you <b>${req.bondUnits} Fibt</b>.</p>` : '<p class="action-copy">The request was cancelled before a reply was sealed. The hold was cancelled and your funds are spendable again.</p>'}
        ${ghost ? (req.bondSlashed && slash
          ? `<div class="slash-proof"><span>Bond paid</span><b>${slash.amountUnits} Fibt</b><code class="mono">${esc(shortHash(slash.paymentHash, 14, 8))}</code><small>keysend · ${esc(slash.status)}</small></div>`
          : `<p class="notice-box">Bond payout is being sent… refresh in a moment.</p>`) : ''}
      </div>`;
    }
    if (req.status === 'expired_unpaid') {
      return `
      <div class="card action-card">
        <div class="card-eyebrow">INVOICE EXPIRED</div>
        <h3 class="action-title">Nothing was paid.</h3>
        <p class="action-copy">The invoice expired before payment arrived. Nothing moved.</p>
        <a class="btn btn-dark btn-sm" href="#/ask/${esc(req.expertHandle)}">Start a new request</a>
      </div>`;
    }
    return '';
  }

  // Expert desk actions
  if (req.status === 'awaiting_payment') {
    return `
    <div class="card action-card">
      <div class="card-eyebrow">WAITING FOR ASKER</div>
      <h3 class="action-title">Nothing to do yet.</h3>
      <p class="action-copy">The asker has the hold invoice. Once it reaches <code>Received</code>, the reply window starts and you can seal a reply here.</p>
    </div>`;
  }
  if (req.status === 'held') {
    const staleK = loadLocal(`vouch:k:${req.id}`);
    return `
    <div class="card action-card">
      <div class="card-eyebrow">FUNDS HELD · WRITE &amp; SEAL</div>
      <div class="countdown small" data-countdown-to="${req.replyDeadlineAt}">—</div>
      <label for="reply-text">Your reply</label>
      <textarea id="reply-text" rows="8" maxlength="12000" placeholder="Write the answer the asker paid for. It is encrypted in this browser with a fresh key K before anything leaves your device."></textarea>
      <button class="btn btn-dark btn-lg btn-full" id="seal-btn"><span>Seal reply &amp; publish commitment</span></button>
      <p class="form-fine">Your browser encrypts the reply (AES-256-GCM under a key derived from fresh random <code>K</code>), sends only ciphertext + <code>H<sub>K</sub></code>, and stores <code>K</code> on this device. The gateway signs a commitment. <code>K</code> is released only after the asker settles.</p>
      ${staleK ? `<p class="form-fine">A key from an earlier attempt is stored on this device; sealing again replaces it.</p>` : ''}
    </div>`;
  }
  if (req.status === 'sealed' && !req.settledAt) {
    const localK = loadLocal(`vouch:k:${req.id}`);
    return `
    <div class="card action-card">
      <div class="card-eyebrow">REPLY SEALED · WAITING FOR REVEAL</div>
      <h3 class="action-title">The asker must reveal R to pay you.</h3>
      <p class="action-copy">Your reply is encrypted and committed. Settlement happens when the asker reveals their secret <code>R</code>; then release <code>K</code> here.</p>
      <div class="secret-line ${localK ? '' : 'warn-line'}">
        <span>Reply key K</span>
        ${localK ? `<code class="mono">${esc(shortHash(localK, 14, 8))}</code><small>stored on this device only</small>` : '<small>not found on this device — keep the device that sealed the reply, or paste K below</small>'}
      </div>
      ${localK ? '' : `<label for="manual-k-save">Paste K to store it on this device</label><input id="manual-k-save" class="mono-input" placeholder="0x… 64 hex chars" autocomplete="off" /><button class="btn btn-outline btn-sm" id="save-k-btn">Store K on this device</button>`}
      <a class="btn btn-outline btn-sm btn-full" href="#/r/${esc(req.id)}">Open asker view</a>
    </div>`;
  }
  if (req.status === 'settled' && !req.releasedK) {
    const localK = loadLocal(`vouch:k:${req.id}`);
    return `
    <div class="card action-card highlight-card">
      <div class="card-eyebrow">SETTLED · RELEASE THE KEY</div>
      <h3 class="action-title">${req.priceUnits} Fibt received. Release K to deliver your reply.</h3>
      <p class="action-copy">The asker’s reveal settled the hold. Release <code>K</code> so their browser can verify <code>SHA-256(K) = H<sub>K</sub></code> and decrypt your reply.</p>
      ${localK
        ? `<div class="secret-line"><span>Reply key K</span><code class="mono">${esc(shortHash(localK, 14, 8))}</code><small>stored on this device</small></div>
           <button class="btn btn-dark btn-lg btn-full" id="release-btn"><span>Release key K to the asker</span></button>`
        : `<label for="manual-k">Paste reply key K <span class="optional">(from the sealing device)</span></label><input id="manual-k" class="mono-input" placeholder="0x… 64 hex chars" autocomplete="off" />
           <button class="btn btn-dark btn-lg btn-full" id="release-btn"><span>Release key K to the asker</span></button>`}
      <p class="form-fine">If you don’t release K within ${req.keyReleaseGraceSeconds || 20}s of settlement, the asker can claim your ${req.bondUnits} Fibt bond.</p>
    </div>`;
  }
  if (req.status === 'settled' && req.releasedK) {
    return `
    <div class="card action-card success-card">
      <div class="card-eyebrow">COMPLETE</div>
      <h3 class="action-title">Key released. Reply delivered.</h3>
      <p class="action-copy">The asker decrypted your reply and the ${req.priceUnits} Fibt payment is yours.</p>
      <a class="btn btn-outline btn-sm btn-full" href="#/r/${esc(req.id)}">View asker page</a>
    </div>`;
  }
  if (req.status === 'cancelled') {
    const ghost = req.cancelReason === 'ghost_deadline';
    return `
    <div class="card action-card ${ghost ? 'slash-card' : ''}">
      <div class="card-eyebrow">${ghost ? 'WINDOW EXPIRED · BOND SLASHED' : 'CANCELLED'}</div>
      <h3 class="action-title">${ghost ? `You missed the reply window. Your bond paid ${req.bondUnits} Fibt to the asker.` : 'The asker cancelled before you sealed a reply.'}</h3>
      <p class="action-copy">${ghost ? '<code>cancel_invoice(H)</code> returned the held funds to the asker and a real keysend paid the penalty from the expert node.' : 'The hold was cancelled and the asker’s funds are spendable again. No bond was taken.'}</p>
      ${req.bondSlashed && req.bondSlash ? `<div class="slash-proof"><span>Bond paid</span><b>${req.bondSlash.amountUnits} Fibt</b><code class="mono">${esc(shortHash(req.bondSlash.paymentHash, 14, 8))}</code><small>keysend · ${esc(req.bondSlash.status)}</small></div>` : ''}
    </div>`;
  }
  return '';
}

function mainExtras(req, expertView) {
  let html = '';
  const ghost = req.status === 'cancelled' && req.cancelReason === 'ghost_deadline';
  if (req.ciphertext && req.commitment && !req.releasedK) html += sealedBlock(req);
  if (req.status === 'settled' && req.releasedK) {
    html += `
    <div class="card reply-card" id="reply-card">
      <div class="card-top-row">
        <div class="card-eyebrow">${expertView ? 'DELIVERED REPLY' : 'REPLY · VERIFIED &amp; DECRYPTED'}</div>
        <span class="verified-chip">VERIFIED</span>
      </div>
      ${req.status === 'settled' && req.releasedK ? '' : ''}
      <div class="reply-text" id="reply-text-box"><span class="muted">Decrypting in your browser…</span></div>
      <div class="verify-row" id="reply-verify"></div>
      <div class="reply-foot">
        <span>From ${esc(req.expert?.name || req.expertHandle)}</span>
        <span>settled ${esc(fmtTime(req.settledAt))}</span>
        <span>key released ${esc(fmtTime(req.keyReleasedAt))}</span>
      </div>
    </div>`;
  }
  if (ghost) {
    html += `
    <div class="card ghost-card">
      <div class="card-eyebrow">AUTO-REFUND PROOF</div>
      <h3>The hold cancelled itself. No reverse payment was made.</h3>
      <div class="ghost-grid">
        <div><span>Invoice status</span><b>Cancelled</b><small>cancel_invoice(H) at Received</small></div>
        <div><span>Asker payment</span><b>${esc(req.payment?.status || 'Failed')} · ${esc(req.payment?.failedError || 'InvoiceCancelled')}</b><small>status returned by FNN get_payment</small></div>
        <div><span>Funds returned</span><b>${req.priceUnits} Fibt</b><small>channel capacity restored, principal never settled</small></div>
        <div><span>Bond penalty</span><b>${req.bondSlashed ? `${req.bondUnits} Fibt paid` : 'processing…'}</b><small>${req.bondSlashed && req.bondSlash ? `keysend ${shortHash(req.bondSlash.paymentHash, 10, 6)}` : 'real keysend from expert node'}</small></div>
      </div>
    </div>`;
  }
  return html;
}

function pageHtml(req, expertView) {
  const expert = req.expert || {};
  const first = (expert.name || req.expertHandle || 'Expert').split(' ')[0];
  const ghost = req.status === 'cancelled' && req.cancelReason === 'ghost_deadline';
  const action = actionPanel(req, expertView);
  const extras = mainExtras(req, expertView);
  const header = expertView
    ? `<div class="expert-desk-bar"><div><span class="desk-kicker">EXPERT DESK</span><b>Answering as ${esc(expert.name || req.expertHandle)}</b></div><div class="desk-right"><span class="${statusClass(req)}">${esc(statusLabel(req))}</span><a class="btn btn-outline btn-sm" href="#/r/${esc(req.id)}">Ask view</a></div></div>`
    : '';
  return `
  <section class="wrap section req-wrap">
    ${header}
    <div class="req-top">
      ${expertView ? `<a class="back-link" href="#/r/${esc(req.id)}">← Back to asker view</a>` : `<a class="back-link" href="#/ask/${esc(req.expertHandle)}">← Ask ${esc(first)} again</a>`}
      ${expertView ? '' : `<div class="req-top-right"><span class="mono req-id">${esc(req.id)}</span><span class="${statusClass(req)}">${esc(statusLabel(req))}</span></div>`}
    </div>
    <div class="req-grid">
      <div class="req-main">
        <div class="card brief-card">
          <div class="card-eyebrow">${expertView ? 'ASKER’S BRIEF' : 'YOUR BRIEF'}</div>
          <blockquote class="brief-quote">${esc(req.brief)}</blockquote>
          <div class="brief-meta">
            <span><b>${esc(expert.name || req.expertHandle)}</b> · ${esc(expert.role || '')}</span>
            <span>${req.priceUnits} Fibt · ${req.replyWindowSeconds >= 3600 ? `${Math.round(req.replyWindowSeconds / 3600)}h` : `${req.replyWindowSeconds}s`} window · ${req.bondUnits} Fibt bond</span>
          </div>
        </div>
        ${extras}
        <div class="card timeline-card">
          <div class="card-top-row"><h2>Payment lifecycle</h2><span class="mono muted">#${String(req.seq || 0).padStart(3, '0')}</span></div>
          ${timeline(req)}
        </div>
        ${evidenceBlock(req)}
      </div>
      <aside class="req-side">
        ${action}
        <div class="side-mini-card">
          <div class="side-mini-title">Ask, in one line</div>
          <p>Money is held in your channel · reply is sealed · you reveal R to settle and unlock · ghosting cancels the hold and pays the bond.</p>
          <a href="#/how">How the protocol works →</a>
        </div>
        ${ghost ? '' : `<div class="side-mini-card muted-card"><div class="side-mini-title">Testnet proof</div><p>Real FNN v0.10.1 on CKB Pudge. Fibt has no real-money value. <a href="#/proof">See raw RPC →</a></p></div>`}
      </aside>
    </div>
  </section>`;
}

export async function renderRequest(root, id, expertView) {
  let destroyed = false;
  let req = null;
  let renderKey = '';
  let verifying = false;

  root.innerHTML = `<div class="loading-block"><span class="spinner"></span>Loading request…</div>`;

  async function fetchReq() {
    try {
      const res = await api(`/api/requests/${encodeURIComponent(id)}`);
      return res.request;
    } catch (err) {
      if (!destroyed) {
        root.innerHTML = `<section class="wrap section"><div class="error-box"><h2>Request not found</h2><p>${esc(err.message)}</p><a class="btn btn-dark" href="#/">Back to home</a></div></section>`;
      }
      return null;
    }
  }

  function keyFor(r) {
    return [r.status, r.heldAt, r.sealedAt, r.settledAt, r.releasedK ? '1' : '0', r.bondSlashed ? '1' : '0', r.cancelledAt, r.revealedPreimage ? '1' : '0', r.bondSlash?.status].join('|');
  }

  async function verifyAndDecrypt() {
    if (!req || destroyed) return;
    const seq = renderKey;
    // Verify signed commitment in asker browser
    const verifyEl = document.getElementById('commit-verify');
    if (verifyEl && req.commitment && req.ciphertext) {
      const checks = await verifyCommitment(req.commitment, req.ciphertext.ciphertextB64);
      if (destroyed || seq !== renderKey || !document.getElementById('commit-verify')) return;
      const allOk = checks.signature && checks.ciphertextHash && checks.payload;
      verifyEl.innerHTML = `${badge(checks.signature, 'commitment signature')}${badge(checks.ciphertextHash, 'ciphertext matches commitment')}${badge(checks.payload, 'payload canonical')}${allOk ? '<span class="verify-note">Signed by the Vouch gateway key. Reply is sealed against tampering.</span>' : '<span class="verify-note bad">Commitment failed verification — do not reveal R.</span>'}`;
    }
    // Decrypt reply if settled + released
    if (req.status === 'settled' && req.releasedK && req.ciphertext && req.commitment) {
      const box = document.getElementById('reply-text-box');
      const vEl = document.getElementById('reply-verify');
      if (!box) return;
      try {
        const K = req.releasedK;
        const hK = await sha256Hex(K);
        const keyOk = hK === req.commitment.hK.toLowerCase();
        const checks = await verifyCommitment(req.commitment, req.ciphertext.ciphertextB64);
        const preimageOk = req.revealedPreimage ? (await sha256Hex(req.revealedPreimage)) === req.paymentHash.toLowerCase() : false;
        const payOk = req.paymentFinalChecked || (req.payment?.status === 'Success' && (req.invoiceFinalStatus === 'Paid' || req.invoiceStatus === 'Paid'));
        let text = '';
        let decryptOk = false;
        if (keyOk) {
          text = await decryptReply(req.ciphertext.ciphertextB64, req.ciphertext.ivB64, K, req.id);
          decryptOk = true;
        }
        if (destroyed || seq !== renderKey) return;
        box.innerHTML = decryptOk ? esc(text).replace(/\n/g, '<br>') : '<span class="muted">Unable to decrypt: the released key does not match the commitment.</span>';
        if (vEl) {
          vEl.innerHTML = [
            badge(checks.signature, 'commitment signature'),
            badge(checks.ciphertextHash, 'ciphertext hash'),
            badge(keyOk, 'SHA-256(K) = H_K'),
            decryptOk ? badge(decryptOk, 'AES-256-GCM decrypt') : '',
            badge(preimageOk, 'SHA-256(R) = H'),
            badge(payOk, 'Fiber payment Success'),
          ].join('');
        }
      } catch (err) {
        box.innerHTML = `<span class="muted">Could not decrypt reply: ${esc(err.message)}</span>`;
      }
    }
  }

  function tickDynamics() {
    if (!req || destroyed) return;
    const now = Date.now();
    root.querySelectorAll('[data-countdown-to]').forEach((el) => {
      const to = Number(el.dataset.countdownTo);
      el.textContent = fmtClock(to - now);
      el.classList.toggle('urgent', to - now < 15000);
    });
    root.querySelectorAll('[data-claim-countdown]').forEach((el) => {
      const to = Number(el.dataset.claimCountdown);
      const rem = to - now;
      const btn = document.getElementById('claim-bond-btn');
      if (rem <= 0) {
        el.textContent = 'Grace period elapsed — the bond is claimable if K stays withheld.';
        el.classList.add('hidden');
        btn?.classList.remove('hidden');
      } else {
        const txt = `Bond claim unlocks in ${fmtClock(rem)} if K is not released.`;
        if (el.textContent !== txt) el.textContent = txt;
        el.classList.remove('hidden');
        btn?.classList.add('hidden');
      }
    });
  }

  function bindHandlers() {
    bindCopyButtons(root);
    const on = (id, ev, fn) => {
      const el = document.getElementById(id);
      if (el) el.addEventListener(ev, fn);
    };
    const btnBusy = (id, busy, label) => {
      const btn = document.getElementById(id);
      if (!btn) return;
      btn.disabled = busy;
      const span = btn.querySelector('span');
      if (span && label) span.textContent = label;
    };

    on('copy-invoice-btn', 'click', () => {
      navigator.clipboard?.writeText(req.invoiceAddress).then(() => toast('Invoice copied')).catch(() => toast('Copy failed', true));
    });

    on('pay-demo-btn', 'click', async () => {
      btnBusy('pay-demo-btn', true, 'Sending real Fiber payment…');
      try {
        await api(`/api/requests/${req.id}/pay-demo`, { method: 'POST' });
        toast('Payment received — funds are now held');
        await refresh(true);
      } catch (err) {
        toast(err.message, true);
        btnBusy('pay-demo-btn', false, `Pay ${req.priceUnits} Fibt from testnet demo wallet`);
      }
    });

    on('cancel-unpaid-btn', 'click', async () => {
      if (!confirm('Cancel this request? The invoice will be cancelled.')) return;
      try {
        await api(`/api/requests/${req.id}/cancel`, { method: 'POST' });
        toast('Request cancelled');
        await refresh(true);
      } catch (err) { toast(err.message, true); }
    });

    on('cancel-held-btn', 'click', async () => {
      if (!confirm('Cancel this request and return your held funds? This cancels the hold invoice on Fiber.')) return;
      try {
        await api(`/api/requests/${req.id}/cancel`, { method: 'POST' });
        toast('Hold cancelled — funds returned');
        await refresh(true);
      } catch (err) { toast(err.message, true); }
    });

    on('reveal-btn', 'click', async () => {
      const R = (loadLocal(`vouch:r:${req.id}`) || document.getElementById('manual-r')?.value || '').trim().toLowerCase();
      if (!/^0x[0-9a-f]{64}$/.test(R)) { toast('Enter a valid 32-byte hex secret R', true); return; }
      const checks = await verifyCommitment(req.commitment, req.ciphertext?.ciphertextB64);
      if (!(checks.signature && checks.ciphertextHash && checks.payload)) {
        toast('Commitment failed verification — not revealing R', true);
        return;
      }
      btnBusy('reveal-btn', true, 'Verifying R and settling on Fiber…');
      try {
        await api(`/api/requests/${req.id}/reveal`, { method: 'POST', body: { R } });
        toast('Settled — payment moved to the expert');
        await refresh(true);
      } catch (err) {
        toast(err.message, true);
        btnBusy('reveal-btn', false, `Reveal R & settle ${req.priceUnits} Fibt`);
      }
    });

    on('release-local-btn', 'click', async () => {
      const K = loadLocal(`vouch:k:${req.id}`);
      if (!K) { toast('No local key K on this device — use the expert desk', true); return; }
      try {
        await api(`/api/requests/${req.id}/release-key`, { method: 'POST', body: { K } });
        removeLocal(`vouch:k:${req.id}`);
        toast('Key released — reply unlocked');
        await refresh(true);
      } catch (err) { toast(err.message, true); }
    });

    on('claim-bond-btn', 'click', async () => {
      btnBusy('claim-bond-btn', true, 'Claiming bond from expert reserve…');
      try {
        const res = await api(`/api/requests/${req.id}/claim-bond`, { method: 'POST' });
        toast(res.request?.bondSlashed ? 'Bond paid to your wallet' : 'Bond payout pending — refresh shortly');
        await refresh(true);
      } catch (err) {
        toast(err.message, true);
        btnBusy('claim-bond-btn', false, `Claim ${req.bondUnits} Fibt bond — key withheld`);
      }
    });

    on('seal-btn', 'click', async () => {
      const text = document.getElementById('reply-text')?.value?.trim() || '';
      if (text.length < 2) { toast('Write a reply first', true); return; }
      btnBusy('seal-btn', true, 'Encrypting in your browser & sealing…');
      try {
        const { Khex, hK, ciphertextB64, ivB64 } = await encryptReply(text, req.id);
        saveLocal(`vouch:k:${req.id}`, Khex);
        await api(`/api/requests/${req.id}/seal`, { method: 'POST', body: { ciphertextB64, ivB64, hK } });
        toast('Reply sealed and committed');
        await refresh(true);
      } catch (err) {
        toast(err.message, true);
        btnBusy('seal-btn', false, 'Seal reply & publish commitment');
      }
    });

    on('save-k-btn', 'click', () => {
      const K = (document.getElementById('manual-k-save')?.value || '').trim().toLowerCase();
      if (!/^0x[0-9a-f]{64}$/.test(K)) { toast('Paste a valid 32-byte hex key K', true); return; }
      saveLocal(`vouch:k:${req.id}`, K);
      toast('Key stored on this device');
      renderShell();
      verifyAndDecrypt();
    });

    on('release-btn', 'click', async () => {
      const K = (loadLocal(`vouch:k:${req.id}`) || document.getElementById('manual-k')?.value || '').trim().toLowerCase();
      if (!/^0x[0-9a-f]{64}$/.test(K)) { toast('Paste the reply key K from the sealing device', true); return; }
      btnBusy('release-btn', true, 'Releasing key K…');
      try {
        await api(`/api/requests/${req.id}/release-key`, { method: 'POST', body: { K } });
        removeLocal(`vouch:k:${req.id}`);
        toast('Key K released — reply unlocked for the asker');
        await refresh(true);
      } catch (err) {
        toast(err.message, true);
        btnBusy('release-btn', false, 'Release key K to the asker');
      }
    });
  }

  function renderShell() {
    root.innerHTML = pageHtml(req, expertView);
    bindHandlers();
    tickDynamics();
    verifyAndDecrypt();
  }

  async function refresh(force = false) {
    const next = await fetchReq();
    if (!next || destroyed) return;
    req = next;
    const key = keyFor(req);
    if (force || key !== renderKey) {
      renderKey = key;
      renderShell();
    } else {
      tickDynamics();
    }
  }

  const first = await fetchReq();
  if (!first || destroyed) return () => { destroyed = true; };
  req = first;
  renderKey = keyFor(req);
  renderShell();

  const poll = setInterval(() => { refresh(false); }, 1500);
  const tick = setInterval(() => { tickDynamics(); }, 500);
  return () => { destroyed = true; clearInterval(poll); clearInterval(tick); };
}
