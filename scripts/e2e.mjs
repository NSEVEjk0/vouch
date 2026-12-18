import { chromium } from 'playwright-core';
const BASE = process.env.BASE_URL || 'http://127.0.0.1:8790';
const EXECUTABLE = process.env.CHROME_PATH || '/root/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome';
const browser = await chromium.launch({ executablePath: EXECUTABLE, args: ['--no-sandbox'] });
const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'] });
const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push('PAGEERROR: ' + e.message));
let fails = 0;
const check = (label, cond, extra = '') => { if (cond) console.log('PASS', label, extra); else { fails++; console.log('FAIL', label, extra); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function api(path, opts = {}) {
  const r = await fetch(`${BASE}${path}`, { ...opts, headers: { 'content-type': 'application/json' } });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error(`${path} -> ${r.status} ${JSON.stringify(j)}`);
  return j;
}
async function waitState(id, pred, timeoutMs = 15000) {
  const start = Date.now();
  let last = null;
  while (Date.now() - start < timeoutMs) {
    last = (await api(`/api/requests/${id}`)).request;
    if (pred(last)) return last;
    await sleep(300);
  }
  throw new Error(`timeout waiting for ${id}: status=${last?.status} bond=${last?.bondSlashed}`);
}

// ---------- 1. Happy path through the UI ----------
await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
check('home renders', await page.locator('.hero h1').innerText().then((t) => /Get paid/.test(t)));
await page.goto(`${BASE}/#/ask/nadia`, { waitUntil: 'networkidle' });
await page.waitForSelector('#brief');
await page.fill('#brief', 'We are launching a paid API on Fiber. What pricing and metering mistakes should we avoid in month one?');
await page.fill('#asker-label', 'e2e-asker');
await page.click('#ask-submit');
await page.waitForURL(/#\/r\/req_[a-f0-9]+/, { timeout: 15000 });
const id1 = page.url().split('/').pop();
check('request created via browser with local R', !!(await page.evaluate((id) => localStorage.getItem(`vouch:r:${id}`), id1)));
let req = await waitState(id1, (r) => r.status === 'awaiting_payment', 5000);
const baseline = await api('/api/health').then((h) => h.channel);
const basePayee = baseline.payee.local_balance, basePayer = baseline.payer.local_balance;
check('hold invoice created on FNN (Open)', req.invoiceStatus === 'Open' && req.paymentHash.startsWith('0x'));
await page.waitForSelector('#pay-demo-btn');
await page.screenshot({ path: 'shots/e2e-01-awaiting.png' });
await page.click('#pay-demo-btn');
req = await waitState(id1, (r) => r.status === 'held', 15000);
check('payment moves hold invoice to Received', req.invoiceStatus === 'Received' && !!req.heldAt);
const snapCreated = req.evidence.balances.find((b) => b.label.startsWith('created'));
const snapHeld = req.evidence.balances.find((b) => b.label.startsWith('held'));
check('funds locked in TLC, expert spendable unchanged', snapHeld && snapCreated && snapHeld.payee.local_balance === snapCreated.payee.local_balance && snapHeld.payee.received_tlc_balance === snapCreated.payee.received_tlc_balance + req.priceUnits * 1e8 && snapHeld.payer.offered_tlc_balance === snapCreated.payer.offered_tlc_balance + req.priceUnits * 1e8 && snapHeld.payer.local_balance === snapCreated.payer.local_balance, JSON.stringify({ before: snapCreated?.payee, held: snapHeld?.payee }));
await page.waitForTimeout(500);
await page.screenshot({ path: 'shots/e2e-02-held.png' });

// Expert desk
await page.goto(`${BASE}/#/r/${id1}/expert`, { waitUntil: 'networkidle' });
await page.waitForSelector('#reply-text');
const replyText = 'Charge per successful call, not per token, and meter from a local ledger you can reconcile. Start with a single price tier and publish the latency budget.';
await page.fill('#reply-text', replyText);
await page.click('#seal-btn');
req = await waitState(id1, (r) => r.status === 'sealed', 10000);
check('reply sealed with ciphertext + commitment', !!req.commitment && req.commitment.ciphertextHash.startsWith('0x') && !!req.ciphertext.ciphertextB64 && !req.releasedK);
check('plaintext never sent to gateway', !JSON.stringify(req).includes('Charge per successful call'));
const K1 = await page.evaluate((id) => localStorage.getItem(`vouch:k:${id}`), id1);
check('expert browser holds K', /^0x[0-9a-f]{64}$/.test(K1 || ''));
await page.screenshot({ path: 'shots/e2e-03-sealed-expert.png' });

// Asker reveal
await page.goto(`${BASE}/#/r/${id1}`, { waitUntil: 'networkidle' });
await page.waitForSelector('#reveal-btn');
await page.waitForFunction(() => document.querySelectorAll('#commit-verify .verify-badge.ok').length >= 3, { timeout: 10000 });
check('asker browser verified signed commitment', true);
await page.waitForTimeout(300);
await page.screenshot({ path: 'shots/e2e-04-sealed-asker.png' });
await page.click('#reveal-btn');
req = await waitState(id1, (r) => r.status === 'settled' && r.invoiceFinalStatus === 'Paid' && r.payment?.status === 'Success' && r.evidence.balances.some((b) => b.label.startsWith('settled')), 15000);
check('reveal settles hold invoice', req.invoiceFinalStatus === 'Paid' && req.payment.status === 'Success' && !!req.revealedPreimage);
const R1 = await page.evaluate((id) => localStorage.getItem(`vouch:r:${id}`), id1);
check('sha256(R) equals payment hash', (await import('node:crypto')).createHash('sha256').update(Buffer.from(R1.slice(2), 'hex')).digest('hex') === req.paymentHash.slice(2));
const snapSettled = req.evidence.balances.find((b) => b.label.startsWith('settled'));
const snapHeld2 = req.evidence.balances.find((b) => b.label.startsWith('held'));
check('channel balances moved by price on settle', snapSettled && snapHeld2 && snapSettled.payee.local_balance === snapHeld2.payee.local_balance + req.priceUnits * 1e8 && snapSettled.payer.local_balance === snapHeld2.payer.local_balance - req.priceUnits * 1e8 && snapSettled.payee.received_tlc_balance === snapHeld2.payee.received_tlc_balance - req.priceUnits * 1e8, JSON.stringify({ payee: snapSettled?.payee.local_balance, payer: snapSettled?.payer.local_balance }));
await page.waitForSelector('#release-local-btn', { timeout: 8000 });
await page.click('#release-local-btn');
req = await waitState(id1, (r) => !!r.releasedK, 8000);
await page.waitForFunction((t) => document.getElementById('reply-text-box')?.innerText.includes('Charge per successful call'), replyText, { timeout: 10000 });
const decrypted = await page.locator('#reply-text-box').innerText();
check('reply decrypts in asker browser after K release', decrypted.includes(replyText));
const badges = await page.locator('#reply-verify .verify-badge.ok').count();
check('all verification badges pass', badges >= 5, `badges=${badges}`);
await page.screenshot({ path: 'shots/e2e-05-unlocked.png' });

// ---------- 2. Ghost flow: real wall-clock expiry -> cancel + bond slash ----------
const ghostExpert = (await api('/api/experts', { method: 'POST', body: JSON.stringify({ name: 'Ghost Test', handle: 'ghost-test', role: 'Automated test expert', bio: 'Short-window expert for expiry verification.', priceUnits: 1, replyWindowSeconds: 10, bondUnits: 1 }) })).expert;
check('short-window test expert created', ghostExpert.handle === 'ghost-test');
await page.goto(`${BASE}/#/ask/ghost-test`, { waitUntil: 'networkidle' });
await page.waitForSelector('#brief');
await page.fill('#brief', 'Ghost test: pay the hold and let the reply window expire without sealing.');
await page.click('#ask-submit');
await page.waitForURL(/#\/r\/req_[a-f0-9]+/, { timeout: 15000 });
const id2 = page.url().split('/').pop();
await page.waitForSelector('#pay-demo-btn');
await page.click('#pay-demo-btn');
let req2 = await waitState(id2, (r) => r.status === 'held', 15000);
check('ghost request is held', req2.status === 'held');
// wait real expiry + bond slash
req2 = await waitState(id2, (r) => r.status === 'cancelled' && r.bondSlashed && r.payment?.status === 'Failed' && r.evidence.balances.some((b) => b.label.startsWith('bond slashed')), 25000);
check('real reply-window expiry cancels invoice', req2.invoiceFinalStatus === 'Cancelled');
check('payment fails with InvoiceCancelled', req2.payment?.status === 'Failed' && req2.payment?.failedError === 'InvoiceCancelled', JSON.stringify(req2.payment));
check('bond slashed in real keysend', req2.bondSlash?.status === 'Success' && req2.bondSlash?.paymentHash?.startsWith('0x'), JSON.stringify(req2.bondSlash));
const snapGhost = req2.evidence.balances;
const snapBefore = snapGhost.find((b) => b.label.startsWith('held'));
const snapAfter = snapGhost.find((b) => b.label.startsWith('bond slashed'));
check('funds returned + 1 Fibt bond moved to asker', snapBefore && snapAfter && snapAfter.payer.local_balance === snapBefore.payer.local_balance + 100000000 && snapAfter.payee.local_balance === snapBefore.payee.local_balance - 100000000, JSON.stringify({ before: snapBefore?.payer.local_balance, after: snapAfter?.payer.local_balance, payeeBefore: snapBefore?.payee.local_balance, payeeAfter: snapAfter?.payee.local_balance }));
await page.waitForFunction(() => document.querySelector('.pill-slash')?.innerText.includes('Cancelled'), { timeout: 8000 });
await page.waitForTimeout(600);
await page.screenshot({ path: 'shots/e2e-06-ghosted.png' });

// ---------- 3. API invariants: wrong R, reveal before seal, cancel ----------
const H = '0x' + (await import('node:crypto')).createHash('sha256').update('vouch-invariant-test-' + Date.now() + '-' + Math.random()).digest('hex');
const created = (await api('/api/requests', { method: 'POST', body: JSON.stringify({ expertHandle: 'nadia', brief: 'Invariant test: reveal must fail before a commitment exists.', paymentHash: H }) })).request;
let r3 = await waitState(created.id, () => true, 1000);
// pay demo for this request to test reveal-before-seal and cancel
await api(`/api/requests/${created.id}/pay-demo`, { method: 'POST' });
r3 = await waitState(created.id, (r) => r.status === 'held', 15000);
let wrongOk = false;
try { await api(`/api/requests/${created.id}/reveal`, { method: 'POST', body: JSON.stringify({ R: H }) }); wrongOk = true; } catch { /* expected */ }
check('reveal rejected before reply is sealed', !wrongOk);
await api(`/api/requests/${created.id}/cancel`, { method: 'POST' });
r3 = await waitState(created.id, (r) => r.status === 'cancelled', 5000);
check('asker cancel returns hold without bond slash', r3.cancelReason === 'asker_cancelled' && !r3.bondSlashed && (r3.invoiceFinalStatus || r3.invoiceStatus) === 'Cancelled');

// ---------- 4. Key-withheld bond claim ----------
const claimExpert = (await api('/api/experts', { method: 'POST', body: JSON.stringify({ name: 'Claim Test', handle: 'claim-test', role: 'Automated test expert', bio: 'Tests the key-withheld bond claim path.', priceUnits: 1, replyWindowSeconds: 60, bondUnits: 1 }) })).expert;
check('claim-test expert created', claimExpert.handle === 'claim-test');
await page.goto(`${BASE}/#/ask/claim-test`, { waitUntil: 'networkidle' });
await page.waitForSelector('#brief');
await page.fill('#brief', 'Key withheld test: seal, reveal, but never release K until the bond is claimed.');
await page.click('#ask-submit');
await page.waitForURL(/#\/r\/req_[a-f0-9]+/, { timeout: 15000 });
const id4 = page.url().split('/').pop();
await page.waitForSelector('#pay-demo-btn');
await page.click('#pay-demo-btn');
await waitState(id4, (r) => r.status === 'held', 15000);
await page.goto(`${BASE}/#/r/${id4}/expert`, { waitUntil: 'networkidle' });
await page.waitForSelector('#reply-text');
await page.fill('#reply-text', 'Sealed reply whose key will be withheld to exercise the bond claim.');
await page.click('#seal-btn');
await waitState(id4, (r) => r.status === 'sealed', 10000);
await page.goto(`${BASE}/#/r/${id4}`, { waitUntil: 'networkidle' });
await page.waitForSelector('#reveal-btn');
await page.click('#reveal-btn');
let req4 = await waitState(id4, (r) => r.status === 'settled', 15000);
check('key-withheld request settled', req4.status === 'settled' && !req4.releasedK);
// clear local K so the single-browser shortcut can't release it
await page.evaluate((id) => localStorage.removeItem(`vouch:k:${id}`), id4);
await page.reload({ waitUntil: 'networkidle' });
await page.waitForSelector('#claim-bond-btn.hidden', { state: 'attached', timeout: 30000 });
await page.waitForFunction(() => !document.getElementById('claim-bond-btn')?.classList.contains('hidden'), { timeout: 30000 });
await page.click('#claim-bond-btn');
req4 = await waitState(id4, (r) => r.bondSlashed, 12000);
check('key-withheld claim slashes bond via real keysend', req4.bondSlashed && req4.bondSlash?.reason === 'key_withheld' && req4.bondSlash?.status === 'Success');
await page.waitForTimeout(500);
await page.screenshot({ path: 'shots/e2e-07-key-withheld.png' });

// ---------- 5. Proof page ----------
await page.goto(`${BASE}/#/proof`, { waitUntil: 'networkidle' });
await page.waitForSelector('.proof-card');
const proofText = await page.locator('#view').innerText();
check('proof page lists settled, ghost and slash evidence', proofText.includes('settled') && proofText.includes('ghost') && proofText.includes('slashed') && proofText.includes('REAL ON PUDGE TODAY'));
const proofCards = await page.locator('.proof-card').count();
check('proof cards rendered', proofCards >= 4, `cards=${proofCards}`);
await page.screenshot({ path: 'shots/e2e-08-proof.png', fullPage: false });

// save evidence summary
const proof = await api('/api/proof');
const fs = await import('node:fs');
fs.writeFileSync('docs/evidence/live-proof-evidence.json', JSON.stringify({ capturedAt: new Date().toISOString(), network: proof.network, channel: proof.channel, counts: proof.counts, requests: proof.requests.slice(0, 12) }, null, 1));
check('no console/page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
console.log(fails === 0 ? 'ALL VOUCH E2E CHECKS PASSED' : `${fails} CHECK(S) FAILED`);
await browser.close();
process.exit(fails === 0 ? 0 : 1);
