import { api } from '../lib/api.js';
import {
  esc, shortHash, fmtTime, statusLabel, statusClass, copyButton, bindCopyButtons, shannons,
} from '../lib/ui.js';

function chanRow(label, c) {
  if (!c) return `<div class="console-row"><span>${esc(label)}</span><b>unavailable</b></div>`;
  return `
    <div class="console-row"><span>${esc(label)} state</span><b>${esc(c.state)} · ${c.enabled ? 'enabled' : 'disabled'}</b></div>
    <div class="console-row"><span>${esc(label)} local balance</span><b>${shannons(c.local_balance)}</b></div>
    <div class="console-row"><span>${esc(label)} remote balance</span><b>${shannons(c.remote_balance)}</b></div>
    <div class="console-row"><span>${esc(label)} offered TLC</span><b>${shannons(c.offered_tlc_balance)}</b></div>
    <div class="console-row"><span>${esc(label)} received TLC</span><b>${shannons(c.received_tlc_balance)}</b></div>`;
}

function proofCard(r, expertsByHandle) {
  const expert = expertsByHandle[r.expertHandle] || r.expert || {};
  const snapshots = r.evidence?.balances || [];
  const rpc = r.evidence?.rpc || [];
  return `
  <article class="proof-card">
    <div class="proof-head">
      <div>
        <div class="proof-idline"><code class="mono">${esc(r.id)}</code><span class="${statusClass(r)}">${esc(statusLabel(r))}</span></div>
        <h3>${esc(expert.name || r.expertHandle)} · ${r.priceUnits} Fibt <span class="muted">· ${esc(fmtTime(r.createdAt))}</span></h3>
        <p class="proof-brief">“${esc((r.brief || '').slice(0, 180))}${(r.brief || '').length > 180 ? '…' : ''}”</p>
      </div>
      <div class="proof-price">${r.priceUnits} <small>Fibt</small></div>
    </div>
    <div class="proof-grid">
      <div><span>Payment hash H</span><code class="mono">${esc(shortHash(r.paymentHash, 16, 10))}</code>${copyButton(r.paymentHash, 'Copy')}</div>
      <div><span>Invoice status</span><b>${esc(r.invoiceFinalStatus || r.invoiceStatus || (r.status === 'settled' ? 'Paid' : r.status === 'cancelled' ? 'Cancelled' : '—'))}</b></div>
      <div><span>Reply commitment</span>${r.commitment ? `<code class="mono">${esc(shortHash(r.commitment.ciphertextHash, 16, 10))}</code>` : '<b class="muted">not sealed</b>'}</div>
      <div><span>Signed commitment</span>${r.commitment ? `<code class="mono">${esc(shortHash(r.commitment.signature, 16, 8))}</code>` : '<b class="muted">—</b>'}</div>
      <div><span>Revealed preimage R</span>${r.revealedPreimage ? `<code class="mono">${esc(shortHash(r.revealedPreimage, 16, 8))}</code>` : '<b class="muted">— never needed for refund</b>'}</div>
      <div><span>Payment result</span><b>${r.payment?.status ? `${esc(r.payment.status)}${r.payment.failedError ? ` · ${esc(r.payment.failedError)}` : ''}` : '—'}</b></div>
      <div><span>Released key K</span>${r.releasedK ? `<code class="mono">${esc(shortHash(r.releasedK, 16, 8))}</code>` : '<b class="muted">—</b>'}</div>
      <div><span>Bond slash</span>${r.bondSlashed && r.bondSlash ? `<b>${r.bondSlash.amountUnits} Fibt · ${esc(r.bondSlash.reason)}</b><code class="mono">${esc(shortHash(r.bondSlash.paymentHash, 16, 8))}</code>` : '<b class="muted">none</b>'}</div>
    </div>
    <details class="proof-details">
      <summary>Raw RPC & balance snapshots <span class="evidence-meta">${rpc.length} calls · ${snapshots.length} snapshots</span></summary>
      <div class="proof-details-inner">
        ${snapshots.map((b) => `
          <div class="snap-row">
            <div class="snap-label">${esc(b.label)} <span class="snap-time">${esc(fmtTime(b.at))}</span></div>
            <div class="snap-vals">
              <div><b>Expert node</b> local ${shannons(b.payee?.local_balance)} · received TLC ${shannons(b.payee?.received_tlc_balance)} · remote ${shannons(b.payee?.remote_balance)}</div>
              <div><b>Asker/demo node</b> local ${shannons(b.payer?.local_balance)} · offered TLC ${shannons(b.payer?.offered_tlc_balance)} · remote ${shannons(b.payer?.remote_balance)}</div>
            </div>
          </div>`).join('')}
        ${rpc.map((x) => `
          <div class="rpc-row">
            <div class="rpc-head"><span class="rpc-node">${esc(x.node)}</span><code class="mono">${esc(x.method)}</code><span class="rpc-time">${esc(fmtTime(x.at))}</span></div>
            <pre class="rpc-json">${esc(JSON.stringify({ params: x.params, result: x.result }, null, 1))}</pre>
          </div>`).join('')}
      </div>
    </details>
    <a class="proof-open" href="#/r/${esc(r.id)}">Open request →</a>
  </article>`;
}

export async function renderProof(root) {
  root.innerHTML = `<div class="loading-block"><span class="spinner"></span>Loading live proof…</div>`;
  let proof;
  try {
    proof = await api('/api/proof');
  } catch (err) {
    root.innerHTML = `<section class="wrap section"><div class="error-box"><h2>Proof API unreachable</h2><p>${esc(err.message)}</p></div></section>`;
    return;
  }
  const expertsByHandle = Object.fromEntries((proof.experts || []).map((e) => [e.handle, e]));
  const counts = proof.counts || {};
  const ch = proof.channel;
  root.innerHTML = `
  <section class="wrap section">
    <div class="page-head">
      <div class="eyebrow">LIVE PROOF · CKB PUDGE TESTNET</div>
      <h1>Every claim, checkable.</h1>
      <p>This page reads the running Vouch gateway. Each request below carries its real Fiber RPC calls, hashes, signed commitment, channel balance deltas and bond payout hash. Nothing here is a mock rail.</p>
    </div>

    <div class="proof-console">
      <div class="console-col">
        <div class="console-title">NETWORK</div>
        <div class="console-row"><span>Network</span><b>${esc(proof.network.name)}</b></div>
        <div class="console-row"><span>Currency</span><b>${esc(proof.network.currency)} · testnet CKB</b></div>
        <div class="console-row"><span>FNN version</span><b>${esc(proof.network.fnnVersion || '—')}</b></div>
        <div class="console-row"><span>Hold hash algorithm</span><b>sha256</b></div>
        <div class="console-row"><span>Gateway time</span><b>${esc(fmtTime(proof.at))}</b></div>
        <div class="console-title spacer">GATEWAY SIGNING KEY (ECDSA P-256)</div>
        <div class="console-key mono">${esc(proof.gateway.publicKeySpkiB64)}</div>
        <div class="console-row"><span>Commitment format</span><code class="mono small">${esc(proof.gateway.commitmentPayloadFormat)}</code></div>
      </div>
      <div class="console-col">
        <div class="console-title">CHANNEL · ${esc(ch?.payee?.channel_id ? shortHash(ch.payee.channel_id, 12, 8) : '—')}</div>
        ${chanRow('Payee', ch?.payee)}
      </div>
      <div class="console-col">
        <div class="console-title">COUNTERPARTY</div>
        ${chanRow('Payer', ch?.payer)}
        <div class="console-row"><span>Payee pubkey</span><code class="mono small">${esc(shortHash(proof.nodes.payee.pubkey, 16, 8))}</code></div>
        <div class="console-row"><span>Payer pubkey</span><code class="mono small">${esc(shortHash(proof.nodes.payer.pubkey, 16, 8))}</code></div>
        <div class="console-row"><span>Channel id</span><code class="mono small">${esc(shortHash(ch?.payee?.channel_id, 16, 8))}</code></div>
        <div class="console-row"><span>Funding outpoint</span><code class="mono small">${esc(shortHash(ch?.payee?.channel_outpoint, 16, 8))}</code></div>
      </div>
    </div>

    <div class="count-strip">
      <div><b>${counts.total ?? 0}</b><span>requests created</span></div>
      <div><b>${counts.settled ?? 0}</b><span>settled with preimage</span></div>
      <div><b>${counts.cancelledGhost ?? 0}</b><span>ghost cancels on real expiry</span></div>
      <div><b>${counts.slashed ?? 0}</b><span>bond payouts (keysend)</span></div>
      <div><b>${counts.held ?? 0}</b><span>currently held</span></div>
    </div>

    <div class="truth-grid">
      <div class="truth-col truth-real">
        <div class="truth-head"><i class="dot"></i>REAL ON PUDGE TODAY</div>
        <ul>${(proof.truth?.real || []).map((x) => `<li>${esc(x)}</li>`).join('')}</ul>
      </div>
      <div class="truth-col truth-aid">
        <div class="truth-head"><i class="dot"></i>LABELLED TESTNET AIDS</div>
        <ul>${(proof.truth?.labelled_testnet_aids || []).map((x) => `<li>${esc(x)}</li>`).join('')}</ul>
      </div>
      <div class="truth-col truth-not">
        <div class="truth-head"><i class="dot"></i>NOT YET BUILT</div>
        <ul>${(proof.truth?.not_yet || []).map((x) => `<li>${esc(x)}</li>`).join('')}</ul>
      </div>
    </div>

    <div class="section-head left">
      <div class="eyebrow">REQUEST PROOFS</div>
      <h2>Raw evidence, newest first.</h2>
      <p>Expand any request to read the exact RPC calls and channel balances recorded at each state change. Values are in shannons (1 Fibt = 100,000,000 shannons).</p>
    </div>
    <div class="proof-list">
      ${(proof.requests || []).length
        ? proof.requests.map((r) => proofCard(r, expertsByHandle)).join('')
        : '<div class="empty-card">No requests recorded yet. <a href="#/ask/nadia">Create the first hold request →</a></div>'}
    </div>

    <div class="verify-box">
      <div class="eyebrow">VERIFY IT YOURSELF</div>
      <h2>Three checks anyone can run.</h2>
      <ol class="verify-steps">
        <li><b>Preimage.</b> For any settled request, hash the published <code>R</code> with SHA-256 and compare to <code>paymentHash</code> — they match. The preimage was generated in the asker’s browser, not the gateway’s.</li>
        <li><b>Commitment.</b> Rebuild the payload <code>vouch:reply-commitment:v1|requestId|ciphertextHash|hK|committedAt</code>, hash the base64 ciphertext with SHA-256, and verify the ECDSA P-256 signature against the gateway public key above. The asker page does exactly this in WebCrypto.</li>
        <li><b>Settlement &amp; refund.</b> The RPC log shows <code>get_invoice → Received</code> (expert balance unchanged, held TLC recorded), then either <code>settle_invoice(H, R) → Paid</code> or <code>cancel_invoice(H) → Cancelled</code> with the payer payment <code>Failed / InvoiceCancelled</code> and a real keysend bond payout.</li>
      </ol>
      <div class="verify-actions">
        <a class="btn btn-dark" href="#/ask/nadia">Run the flow yourself</a>
        <a class="btn btn-outline" href="#/how">Read the protocol</a>
      </div>
    </div>
  </section>`;
  bindCopyButtons(root);
}
