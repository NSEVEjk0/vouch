export async function renderHow(root) {
  root.innerHTML = `
  <section class="wrap section narrow-wide">
    <div class="page-head">
      <div class="eyebrow">PROTOCOL</div>
      <h1>Why the preimage is the product.</h1>
      <p>Most paid-AMA and escrow demos keep the payment preimage on a server. Then “held” is a database flag, and “answered” is a button. Vouch moves the secret to the party who should hold it — the asker — and makes the payment rail enforce the promise.</p>
    </div>

    <div class="proto-diagram">
      <div class="proto-col">
        <div class="proto-kicker">ASKER’S BROWSER</div>
        <div class="proto-box strong"><span class="mono">R</span><small>32 random bytes · never sent until reveal</small></div>
        <div class="proto-arrow">↓ SHA-256</div>
        <div class="proto-box"><span class="mono">H = SHA-256(R)</span><small>sent to the gateway with the brief</small></div>
        <div class="proto-box"><span class="mono">R revealed</span><small>only after a signed reply commitment exists</small></div>
      </div>
      <div class="proto-col">
        <div class="proto-kicker">FIBER / CKB PUDGE</div>
        <div class="proto-box"><span class="mono">new_invoice(payment_hash=H, sha256)</span><small>hold invoice · TLC accepted and held</small></div>
        <div class="proto-arrow">↓ asker pays</div>
        <div class="proto-box warn"><span class="mono">get_invoice → Received</span><small>expert’s spendable balance unchanged</small></div>
        <div class="proto-arrow">↓ reveal R</div>
        <div class="proto-box good"><span class="mono">settle_invoice(H, R) → Paid</span><small>funds move in the same beat</small></div>
        <div class="proto-box slash"><span class="mono">cancel_invoice(H) → Cancelled</span><small>on ghost expiry · capacity restored, no reverse payment</small></div>
      </div>
      <div class="proto-col">
        <div class="proto-kicker">EXPERT’S BROWSER</div>
        <div class="proto-box"><span class="mono">K</span><small>fresh 32-byte reply key · stays on this device</small></div>
        <div class="proto-arrow">↓ HKDF + AES-256-GCM</div>
        <div class="proto-box"><span class="mono">C + H_K</span><small>ciphertext + hash of key published</small></div>
        <div class="proto-arrow">↓ gateway signs</div>
        <div class="proto-box"><span class="mono">commitment = ECDSA(C, H_K)</span><small>verifiable in the asker’s browser</small></div>
        <div class="proto-box"><span class="mono">release K after settle</span><small>asker checks SHA-256(K)=H_K and decrypts</small></div>
      </div>
    </div>

    <div class="section-head left">
      <h2>State machine</h2>
    </div>
    <div class="table-wrap">
      <table class="protocol-table">
        <thead><tr><th>State</th><th>What is true on Fiber</th><th>Who can move it forward</th></tr></thead>
        <tbody>
          <tr><td><span class="pill pill-muted">awaiting_payment</span></td><td><code>new_invoice</code> returns an invoice on <code>H</code> with <code>hash_algorithm: sha256</code>. No preimage exists on the expert node.</td><td>Asker pays from their own wallet or the labelled testnet demo wallet.</td></tr>
          <tr><td><span class="pill pill-warn">held</span></td><td><code>get_invoice</code> is <code>Received</code>. The TLC sits in the channel; the expert’s spendable balance has not changed.</td><td>Expert seals an encrypted reply + commitment before the reply deadline.</td></tr>
          <tr><td><span class="pill pill-info">sealed</span></td><td>Still <code>Received</code>. Ciphertext, <code>H_K</code> and a signed commitment are public.</td><td>Asker verifies the commitment and reveals <code>R</code>.</td></tr>
          <tr><td><span class="pill pill-good">settled</span></td><td><code>settle_invoice(H, R)</code> succeeds only if <code>SHA-256(R) = H</code>. Invoice → <code>Paid</code>; payment → <code>Success</code>.</td><td>Expert releases <code>K</code>; asker verifies and decrypts.</td></tr>
          <tr><td><span class="pill pill-slash">cancelled</span></td><td>On a real wall-clock deadline the gateway calls <code>cancel_invoice(H)</code>. Status → <code>Cancelled</code>; payer’s payment → <code>Failed / InvoiceCancelled</code>; balances snap back.</td><td>Bond <code>keysend</code> from the expert node pays the asker.</td></tr>
        </tbody>
      </table>
    </div>

    <div class="faq-grid">
      <article class="faq-card">
        <h3>Can the expert or the gateway settle without the asker?</h3>
        <p>No. The invoice is created with a payment hash whose preimage <code>R</code> was generated in the asker’s browser and never transmitted. Every <code>settle_invoice</code> attempt without <code>R</code> fails. On the live build, <code>R</code> only reaches the gateway when the asker clicks reveal — after a signed commitment exists.</p>
      </article>
      <article class="faq-card">
        <h3>Why not just a pre-auth or a normal invoice?</h3>
        <p>A normal invoice settles immediately, so “held” is a database flag. A card pre-authorization can’t be cancelled for free, can’t reveal a cryptographic secret atomically, and is controlled by processors that exclude high-risk sellers. A Fiber hold invoice is a conditional, non-custodial lock with a single-call cancel.</p>
      </article>
      <article class="faq-card">
        <h3>What exactly does the bond enforce?</h3>
        <p>That a committed, decryptable reply is released. It does not judge whether the answer is useful — no script can. If the expert never seals before the deadline, the bond pays the asker. If the expert settles but withholds <code>K</code> after the grace period, the asker can claim the bond. Reputation (on-time rate, median reply, ghost count) covers quality.</p>
      </article>
      <article class="faq-card">
        <h3>What if the asker never reveals R?</h3>
        <p>The hold can’t be settled by anyone, which is the price of asker-held custody. It eventually expires back to the asker when the TLC timeout passes. Experts keep the work sealed and reputation records it; a small forfeitable request deposit is the clean mitigation on the roadmap.</p>
      </article>
      <article class="faq-card">
        <h3>Is the reply really hidden before reveal?</h3>
        <p>Yes. The expert browser encrypts the reply with AES-256-GCM under a key derived (HKDF-SHA256) from a fresh random <code>K</code>. The gateway receives ciphertext, <code>H_K</code>, and an IV — it signs a commitment to them but never sees plaintext or <code>K</code> until release, which happens only after settlement.</p>
      </article>
      <article class="faq-card">
        <h3>What’s honest about the testnet demo?</h3>
        <p>Payments are real on CKB Pudge testnet in Fibt (no real-money value). The demo payer is clearly labelled as an operator-funded testnet Fiber node so anyone can try the full flow instantly; you can also pay the exact same hold invoice from your own wallet. The bond is a real keysend from the expert node backed by an operator testnet reserve — not yet a trustless CKB cell script. See the <a href="#/proof">live proof page</a> for the full truth matrix.</p>
      </article>
    </div>

    <div class="cta-banner">
      <div>
        <div class="eyebrow">SEE IT LIVE</div>
        <h2>One real hold, one real reveal, one real ghost.</h2>
        <p>The proof page publishes the raw RPC calls, hashes, balance snapshots and bond payouts from the running gateway.</p>
      </div>
      <div class="cta-actions">
        <a class="btn btn-dark btn-lg" href="#/proof">Open live proof</a>
        <a class="btn btn-outline btn-lg" href="#/ask/nadia">Try the demo expert</a>
      </div>
    </div>
  </section>`;
}
