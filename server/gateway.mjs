/**
 * Vouch gateway — owns request state, Fiber RPC calls, commitment signing, the
 * wall-clock scheduler and the proof API. It never holds an asker's R before
 * reveal and never receives an expert's K before release: the browser on each
 * side is the only place those secrets live until the protocol calls for them.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  FiberNode, FiberRpcError, unitsToShannonsHex, invoiceStatus,
  channelSummary, sha256Hex, hexToInt,
} from './fiber.mjs';
import { loadOrCreateSigningKey, commitmentPayload, signPayload } from './signing.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const PORT = Number(process.env.PORT || 8790);
const PAYEE_URL = process.env.VOUCH_PAYEE_RPC || 'http://127.0.0.1:8237';
const PAYER_URL = process.env.VOUCH_PAYER_RPC || 'http://127.0.0.1:8227';
const CURRENCY = process.env.VOUCH_CURRENCY || 'Fibt';
const SHANNONS_PER_UNIT = Number(process.env.VOUCH_SHANNONS_PER_UNIT || 100_000_000);
const DATA_PATH = process.env.VOUCH_DATA_PATH || '/root/vouch-data/state.json';
const SIGN_KEY_PATH = process.env.VOUCH_SIGNING_KEY || '/root/vouch-data/signing-key.json';
const SCHEDULER_MS = Number(process.env.VOUCH_SCHEDULER_MS || 1000);
const DEMO_DAILY_MAX_UNITS = Number(process.env.VOUCH_DEMO_DAILY_MAX_UNITS || 60);
const PAY_EXPIRY_SECONDS = Number(process.env.VOUCH_PAY_EXPIRY_SECONDS || 900);
const PEER_N1_TO_N2 = process.env.VOUCH_PEER_N1_TO_N2 || '/ip4/127.0.0.1/tcp/8238';
const PEER_N2_TO_N1 = process.env.VOUCH_PEER_N2_TO_N1 || '/ip4/127.0.0.1/tcp/8228';
const MAX_BRIEF = 2000;
const MAX_REPLY_BYTES = 32 * 1024;

const payee = new FiberNode('payee', PAYEE_URL);
const payer = new FiberNode('payer', PAYER_URL);
const signing = loadOrCreateSigningKey(SIGN_KEY_PATH);

let payeeInfo = null;
let payerInfo = null;
let schedulerBusy = false;
const reconcileLocks = new Set();

// ---------------- state ----------------

function defaultState() {
  const now = new Date().toISOString();
  return {
    version: 1,
    seq: 0,
    createdAt: now,
    experts: {
      nadia: {
        handle: 'nadia',
        name: 'Nadia Okafor',
        role: 'Fractional Product Operator · ex-Stripe',
        bio: 'I help seed-stage teams price, scope and ship payments products. I get more inbound than I can answer, so every Vouch reply is short, direct and guaranteed — or you get your money back plus my bond. Demo profile · 90-second reply window so you can watch a hold expire live.',
        priceUnits: 2,
        replyWindowSeconds: 90,
        bondUnits: 3,
        keyReleaseGraceSeconds: 20,
        color: '#1f5b4f',
        initials: 'NO',
        createdAt: now,
      },
    },
    requests: {},
    demoSpend: { day: '', units: 0 },
  };
}

function loadState() {
  try {
    const raw = JSON.parse(fs.readFileSync(DATA_PATH, 'utf8'));
    if (raw && raw.experts && raw.requests) return raw;
  } catch { /* fresh */ }
  return defaultState();
}

let state = loadState();

function persist() {
  fs.mkdirSync(path.dirname(DATA_PATH), { recursive: true });
  const tmp = `${DATA_PATH}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 1), { mode: 0o600 });
  fs.renameSync(tmp, DATA_PATH);
}

function newRequestId() {
  return `req_${crypto.randomBytes(6).toString('hex')}`;
}

// ---------------- evidence helpers ----------------

function logRpc(req, nodeName, method, params, resultSummary) {
  if (!req) return;
  req.evidence ??= { rpc: [], balances: [] };
  req.evidence.rpc.push({
    at: new Date().toISOString(),
    node: nodeName,
    method,
    params,
    result: resultSummary,
  });
  if (req.evidence.rpc.length > 80) req.evidence.rpc.splice(0, req.evidence.rpc.length - 80);
}

async function balanceSnapshot(label, req = null) {
  try {
    const [pc, qc] = await Promise.all([payee.listChannels(), payer.listChannels()]);
    const snap = {
      label,
      at: new Date().toISOString(),
      payee: channelSummary(pc[0]),
      payer: channelSummary(qc[0]),
    };
    if (req) {
      req.evidence ??= { rpc: [], balances: [] };
      req.evidence.balances.push(snap);
      if (req.evidence.balances.length > 20) req.evidence.balances.splice(0, req.evidence.balances.length - 20);
    }
    return snap;
  } catch (err) {
    return { label, at: new Date().toISOString(), error: err.message };
  }
}

// ---------------- fiber state helpers ----------------

async function refreshNodeInfo() {
  try { payeeInfo = await payee.nodeInfo(); } catch { /* keep old */ }
  try { payerInfo = await payer.nodeInfo(); } catch { /* keep old */ }
  return { payeeInfo, payerInfo };
}

async function ensurePeers() {
  try {
    const [p1, p2] = await Promise.all([payer.listPeers(), payee.listPeers()]);
    const p1has = payeeInfo && p1.some((p) => p.pubkey === payeeInfo.pubkey);
    const p2has = payerInfo && p2.some((p) => p.pubkey === payerInfo.pubkey);
    if (!p1has && payeeInfo) await payer.connectPeer({ pubkey: payeeInfo.pubkey, address: PEER_N1_TO_N2 }).catch(() => null);
    if (!p2has && payerInfo) await payee.connectPeer({ pubkey: payerInfo.pubkey, address: PEER_N2_TO_N1 }).catch(() => null);
  } catch { /* ignore */ }
}

function markHeld(req) {
  if (req.status !== 'awaiting_payment') return;
  const now = Date.now();
  req.status = 'held';
  req.heldAt = now;
  req.replyDeadlineAt = now + req.replyWindowSeconds * 1000;
}

function dateStr(ms) {
  return new Date(ms).toISOString();
}

async function slashBond(req, reason) {
  if (!req || req.bondSlashed || req._slashing) return;
  if (!payerInfo?.pubkey) await refreshNodeInfo();
  if (!payerInfo?.pubkey) throw new Error('payer node pubkey unavailable');
  req._slashing = true;
  try {
    req.bondSlashAttempts = (req.bondSlashAttempts || 0) + 1;
    const amountUnits = req.bondUnits;
    const payment = await payee.keysend({ targetPubkey: payerInfo.pubkey, amountUnits, shannonsPerUnit: SHANNONS_PER_UNIT });
    const paymentHash = payment?.payment_hash;
    logRpc(req, 'payee', 'send_payment(keysend bond)', {
      target_pubkey: payerInfo.pubkey, amount: unitsToShannonsHex(amountUnits, SHANNONS_PER_UNIT), keysend: true, reason,
    }, { payment_hash: paymentHash, status: payment?.status ?? null });
    if (!paymentHash) throw new Error('keysend returned no payment_hash');
    const final = await payee.waitPaymentStatus(paymentHash, ['Success'], 10000);
    logRpc(req, 'payee', 'get_payment(bond)', { payment_hash: paymentHash }, {
      status: final?.status ?? 'unknown', fee: final?.fee ?? null, failed_error: final?.failed_error ?? null,
    });
    if (final?.status === 'Success') {
      req.bondSlashed = true;
      req.bondSlash = {
        reason,
        amountUnits,
        paymentHash,
        status: 'Success',
        feeShannons: final?.fee ? Number(BigInt(final.fee)) : 0,
        fromPubkey: payeeInfo?.pubkey ?? null,
        toPubkey: payerInfo.pubkey,
        at: new Date().toISOString(),
        node: 'payee (expert node keysend)',
      };
      await balanceSnapshot(`bond slashed (${reason})`, req);
      persist();
    } else {
      req.bondSlash = {
        reason, amountUnits, paymentHash, status: final?.status ?? 'unknown',
        failedError: final?.failed_error ?? null, at: new Date().toISOString(),
      };
    }
  } catch (err) {
    req.errors ??= [];
    req.errors.push({ at: new Date().toISOString(), where: 'slashBond', message: err.message });
    if (req.errors.length > 20) req.errors.splice(0, req.errors.length - 20);
  } finally {
    req._slashing = false;
  }
}

async function ghostCancel(req) {
  if (req._cancelling) return;
  req._cancelling = true;
  try {
    const cancelRes = await payee.cancelInvoice(req.paymentHash);
    logRpc(req, 'payee', 'cancel_invoice', { payment_hash: req.paymentHash }, { ok: true, result: cancelRes ?? {} });
    const inv = await payee.waitInvoiceStatus(req.paymentHash, ['Cancelled', 'Paid'], 5000);
    const st = invoiceStatus(inv);
    if (st === 'Cancelled') {
      req.status = 'cancelled';
      req.cancelReason = 'ghost_deadline';
      req.cancelledAt = Date.now();
      req.invoiceFinalStatus = st;
      logRpc(req, 'payee', 'get_invoice(after cancel)', { payment_hash: req.paymentHash }, { status: st });
      try {
        const gp = await payer.waitPaymentStatus(req.paymentHash, ['Failed'], 6000);
        logRpc(req, 'payer', 'get_payment(after cancel)', { payment_hash: req.paymentHash }, {
          status: gp?.status ?? null, failed_error: gp?.failed_error ?? null,
        });
        req.payment ??= {};
        req.payment.status = gp?.status ?? req.payment.status;
        req.payment.failedError = gp?.failed_error ?? req.payment.failedError ?? null;
      } catch { /* best effort */ }
      await balanceSnapshot('cancelled by expiry (ghost)', req);
      persist();
      await slashBond(req, 'ghost_deadline');
    } else if (st === 'Paid') {
      // Should never happen without an asker reveal; record it loudly.
      req.errors ??= [];
      req.errors.push({ at: new Date().toISOString(), where: 'ghostCancel', message: 'invoice unexpectedly Paid' });
    } else {
      req.errors ??= [];
      req.errors.push({ at: new Date().toISOString(), where: 'ghostCancel', message: `cancel returned ${st}` });
    }
  } catch (err) {
    req.errors ??= [];
    req.errors.push({ at: new Date().toISOString(), where: 'ghostCancel', message: err.message });
  } finally {
    req._cancelling = false;
  }
}

async function reconcileRequest(req) {
  if (reconcileLocks.has(req.id)) return;
  reconcileLocks.add(req.id);
  try {
    const st = req.status;
    if (st === 'awaiting_payment') {
      let inv;
      try {
        inv = await payee.getInvoice(req.paymentHash);
      } catch (err) {
        // FNN may drop expired Open invoices; treat missing-after-expiry as expired_unpaid
        if (Date.now() > req.createdAt + req.payExpirySeconds * 1000 + 2000) {
          req.status = 'expired_unpaid';
          req.invoiceFinalStatus = 'Expired';
          persist();
        }
        return;
      }
      const s = invoiceStatus(inv);
      req.invoiceStatus = s;
      if (s === 'Received') {
        logRpc(req, 'payee', 'get_invoice(Received)', { payment_hash: req.paymentHash }, { status: s });
        markHeld(req);
        await balanceSnapshot('held (Received — funds encumbered in TLC)', req);
        persist();
      } else if (s === 'Open') {
        if (Date.now() > req.createdAt + req.payExpirySeconds * 1000) {
          await payee.cancelInvoice(req.paymentHash).catch(() => null);
          req.status = 'expired_unpaid';
          req.invoiceFinalStatus = 'Cancelled';
          persist();
        }
      } else if (s === 'Cancelled' || s === 'Expired') {
        req.status = 'expired_unpaid';
        req.invoiceFinalStatus = s;
        persist();
      }
      return;
    }

    if (st === 'held') {
      let inv;
      try { inv = await payee.getInvoice(req.paymentHash); } catch { return; }
      const s = invoiceStatus(inv);
      req.invoiceStatus = s;
      if (s === 'Received') {
        if (Date.now() > req.replyDeadlineAt) {
          await ghostCancel(req);
        }
      } else if (s === 'Paid') {
        // Paid without a gateway settle call: record anomaly; do not pretend settled.
        req.errors ??= [];
        req.errors.push({ at: new Date().toISOString(), where: 'reconcile', message: 'invoice Paid unexpectedly while held' });
      } else if (s === 'Cancelled') {
        req.status = 'cancelled';
        req.cancelReason = req.cancelReason || 'cancelled_on_node';
        req.cancelledAt = req.cancelledAt || Date.now();
        persist();
      }
      return;
    }

    if (st === 'sealed') {
      try {
        const inv = await payee.getInvoice(req.paymentHash);
        req.invoiceStatus = invoiceStatus(inv);
      } catch { /* ignore */ }
      return;
    }

    if (st === 'settled') {
      if (!req.paymentFinalChecked) {
        try {
          const [inv, gp] = await Promise.all([
            payee.getInvoice(req.paymentHash),
            payer.getPayment(req.paymentHash),
          ]);
          req.invoiceFinalStatus = invoiceStatus(inv);
          req.payment ??= {};
          req.payment.status = gp?.status ?? null;
          req.payment.preimage = gp?.payment_preimage ?? null;
          req.payment.feeShannons = gp?.fee ? Number(BigInt(gp.fee)) : 0;
          if (gp?.status === 'Success' && req.invoiceFinalStatus === 'Paid') req.paymentFinalChecked = true;
          logRpc(req, 'payee', 'get_invoice(settled)', { payment_hash: req.paymentHash }, { status: req.invoiceFinalStatus });
          logRpc(req, 'payer', 'get_payment(settled)', { payment_hash: req.paymentHash }, {
            status: gp?.status ?? null, preimage: gp?.payment_preimage ?? null,
          });
          persist();
        } catch { /* ignore */ }
      }
      return;
    }
  } finally {
    reconcileLocks.delete(req.id);
  }
}

async function reconcileAll() {
  if (schedulerBusy) return;
  schedulerBusy = true;
  try {
    const active = Object.values(state.requests).filter((r) =>
      ['awaiting_payment', 'held', 'sealed', 'settled'].includes(r.status) ||
      (r.status === 'cancelled' && r.cancelReason === 'ghost_deadline' && !r.bondSlashed && (r.bondSlashAttempts || 0) < 3)
    );
    for (const req of active) {
      if (req.bondSlashed || req.status === 'sealed' || req.status === 'settled' || req.status === 'awaiting_payment') {
        await reconcileRequest(req);
      } else if (req.status === 'held') {
        await reconcileRequest(req);
      } else if (req.status === 'cancelled' && r_retry(req)) {
        await slashBond(req, req.cancelReason || 'ghost_deadline');
      }
    }
  } finally {
    schedulerBusy = false;
  }
}

function r_retry(req) {
  return !req.bondSlashed && (req.bondSlashAttempts || 0) < 3 && Date.now() > (req.cancelledAt || 0) + 500;
}

// ---------------- views & stats ----------------

function publicExpert(expert) {
  if (!expert) return null;
  const stats = expertStats(expert.handle);
  return { ...expert, stats };
}

function expertStats(handle) {
  const reqs = Object.values(state.requests).filter((r) => r.expertHandle === handle);
  const relevant = reqs.filter((r) => !r.brief?.startsWith('[test]'));
  const all = reqs; // stats include every real request that reached held or beyond
  const heldReqs = all.filter((r) => ['held', 'sealed', 'settled', 'cancelled'].includes(r.status));
  const sealed = all.filter((r) => r.sealedAt);
  const completed = all.filter((r) => r.status === 'settled');
  const ghosted = all.filter((r) => r.status === 'cancelled' && r.cancelReason === 'ghost_deadline');
  const onTime = sealed.filter((r) => r.replyDeadlineAt && new Date(r.commitment?.committedAt ?? r.sealedAt).getTime() <= r.replyDeadlineAt);
  const replyMs = sealed.map((r) => r.sealedAt - r.heldAt).filter((n) => n > 0).sort((a, b) => a - b);
  const medianReplyMs = replyMs.length ? replyMs[Math.floor(replyMs.length / 2)] : null;
  const slashedUnits = all.reduce((sum, r) => sum + (r.bondSlashed && r.bondSlash?.amountUnits ? r.bondSlash.amountUnits : 0), 0);
  void relevant;
  return {
    requestsHeld: heldReqs.length,
    repliesSealed: sealed.length,
    completed: completed.length,
    ghosted: ghosted.length,
    onTimeReplies: onTime.length,
    onTimeRate: sealed.length ? onTime.length / sealed.length : null,
    medianReplyMs,
    bondPerRequestUnits: null,
    slashedUnits,
    keyWithheldClaims: all.filter((r) => r.bondSlashed && r.bondSlash?.reason === 'key_withheld').length,
  };
}

function publicRequest(req) {
  if (!req) return null;
  const expert = state.experts[req.expertHandle] || null;
  const now = Date.now();
  const out = {};
  for (const [k, v] of Object.entries(req)) {
    if (k.startsWith('_')) continue;
    out[k] = v;
  }
  out.expert = publicExpert(expert);
  out.invoiceStatus = req.invoiceStatus ?? (req.status === 'settled' ? 'Paid' : req.status === 'cancelled' ? 'Cancelled' : undefined);
  out.keyClaimEligibleAt = req.status === 'settled' && !req.releasedK
    ? (req.settledAt + (req.keyReleaseGraceSeconds || 60) * 1000) : null;
  out.replyRemainingMs = req.status === 'held' && req.replyDeadlineAt ? Math.max(0, req.replyDeadlineAt - now) : null;
  out.computed = {
    canPayDemo: req.status === 'awaiting_payment',
    canSeal: req.status === 'held' && now <= (req.replyDeadlineAt ?? 0),
    canReveal: req.status === 'sealed',
    canReleaseKey: req.status === 'settled' && !req.releasedK,
    canClaimBond: req.status === 'settled' && !req.releasedK && now >= (req.settledAt + (req.keyReleaseGraceSeconds || 60) * 1000),
    canCancel: req.status === 'held' && !req.sealedAt,
    isGhosted: req.status === 'cancelled' && req.cancelReason === 'ghost_deadline',
  };
  return out;
}

function validHex32(v, prefix = true) {
  if (typeof v !== 'string') return false;
  return prefix ? /^0x[0-9a-fA-F]{64}$/.test(v) : /^[0-9a-fA-F]{64}$/.test(v);
}

function hexToBytes(hex) {
  return Buffer.from(String(hex).replace(/^0x/, ''), 'hex');
}

// ---------------- HTTP ----------------

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.json': 'application/json', '.woff2': 'font/woff2', '.woff': 'font/woff',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.mp4': 'video/mp4',
};

function send(res, status, body, headers = {}) {
  const isBuf = Buffer.isBuffer(body);
  res.writeHead(status, {
    'access-control-allow-origin': '*',
    'access-control-allow-headers': 'content-type',
    'access-control-allow-methods': 'GET,POST,OPTIONS',
    'cache-control': 'no-store',
    ...headers,
  });
  res.end(isBuf ? body : JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 200 * 1024) { reject(new Error('body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { reject(new Error('invalid JSON body')); }
    });
    req.on('error', reject);
  });
}

const rate = new Map();
function rateOk(ip) {
  const now = Date.now();
  const e = rate.get(ip) || { t: now, n: 0 };
  if (now - e.t > 60_000) { e.t = now; e.n = 0; }
  e.n++;
  rate.set(ip, e);
  if (rate.size > 5000) rate.clear();
  return e.n <= 300;
}

async function handleApi(req, res, url) {
  const httpReq = req;
  const method = req.method;
  const pathname = url.pathname.replace(/\/+$/, '') || '/api';
  if (method === 'OPTIONS') return send(res, 204, {});
  if (!rateOk(req.socket.remoteAddress || 'unknown')) return send(res, 429, { error: 'rate_limited' });

  // health
  if (method === 'GET' && pathname === '/api/health') {
    await refreshNodeInfo().catch(() => null);
    let channels = null;
    try { channels = await balanceSnapshot('health'); } catch { /* ignore */ }
    return send(res, 200, {
      ok: true,
      name: 'Vouch gateway',
      rail: 'FiberRpcRail',
      network: 'CKB Pudge testnet',
      fnnVersion: payeeInfo?.version ?? null,
      currency: CURRENCY,
      shannonsPerUnit: SHANNONS_PER_UNIT,
      payeePubkey: payeeInfo?.pubkey ?? null,
      payerPubkey: payerInfo?.pubkey ?? null,
      channel: channels ?? null,
      signingPublicKeySpkiB64: signing.publicKeySpkiB64,
      time: new Date().toISOString(),
    });
  }

  // experts
  if (method === 'GET' && pathname === '/api/experts') {
    return send(res, 200, { experts: Object.values(state.experts).map(publicExpert) });
  }
  if (method === 'POST' && pathname === '/api/experts') {
    const body = await readBody(req);
    const name = String(body.name || '').trim().slice(0, 80);
    let handle = String(body.handle || '').trim().toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 32);
    if (!name) return send(res, 400, { error: 'name_required', message: 'Name is required.' });
    if (!handle) handle = `expert-${crypto.randomBytes(3).toString('hex')}`;
    if (state.experts[handle]) return send(res, 409, { error: 'handle_taken', message: 'That handle is already taken.' });
    const priceUnits = Number(body.priceUnits);
    const replyWindowSeconds = Math.round(Number(body.replyWindowSeconds));
    const bondUnits = Number(body.bondUnits);
    if (!(priceUnits >= 1 && priceUnits <= 10)) return send(res, 400, { error: 'bad_price', message: 'Price must be between 1 and 10 Fibt on testnet.' });
    if (!(replyWindowSeconds >= 10 && replyWindowSeconds <= 7 * 24 * 3600)) return send(res, 400, { error: 'bad_window', message: 'Reply window must be between 10 seconds and 7 days.' });
    if (!(bondUnits >= 1 && bondUnits <= 20)) return send(res, 400, { error: 'bad_bond', message: 'Bond must be between 1 and 20 Fibt.' });
    const role = String(body.role || 'Independent expert').trim().slice(0, 120);
    const bio = String(body.bio || '').trim().slice(0, 600);
    const initials = name.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();
    const palette = ['#1f5b4f', '#5b3a1f', '#1f3f6b', '#5b1f47', '#3d4f1f'];
    const expert = {
      handle, name, role, bio, priceUnits, replyWindowSeconds, bondUnits,
      keyReleaseGraceSeconds: Math.min(120, Math.max(20, Math.round(replyWindowSeconds / 4))),
      color: palette[Object.keys(state.experts).length % palette.length],
      initials, createdAt: new Date().toISOString(),
    };
    state.experts[handle] = expert;
    persist();
    return send(res, 201, { expert: publicExpert(expert) });
  }
  let m = pathname.match(/^\/api\/experts\/([a-z0-9-]+)$/);
  if (method === 'GET' && m) {
    const expert = state.experts[m[1]];
    if (!expert) return send(res, 404, { error: 'expert_not_found' });
    return send(res, 200, { expert: publicExpert(expert) });
  }

  // requests collection
  if (method === 'GET' && pathname === '/api/requests') {
    const list = Object.values(state.requests)
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, 100)
      .map((r) => {
        const pr = publicRequest(r);
        return {
          id: pr.id, seq: pr.seq, expertHandle: pr.expertHandle, brief: pr.brief,
          status: pr.status, priceUnits: pr.priceUnits, bondUnits: pr.bondUnits,
          createdAt: pr.createdAt, paymentHash: pr.paymentHash,
          settledAt: pr.settledAt ?? null, cancelledAt: pr.cancelledAt ?? null,
          bondSlashed: !!pr.bondSlashed, cancelReason: pr.cancelReason ?? null,
          commitment: pr.commitment ? { ciphertextHash: pr.commitment.ciphertextHash, hK: pr.commitment.hK, committedAt: pr.commitment.committedAt } : null,
          payment: pr.payment ?? null, bondSlash: pr.bondSlash ?? null,
          revealedPreimage: pr.revealedPreimage ?? null, releasedK: pr.releasedK ?? null,
        };
      });
    return send(res, 200, { requests: list });
  }

  if (method === 'POST' && pathname === '/api/requests') {
    const body = await readBody(req);
    const expert = state.experts[body.expertHandle];
    if (!expert) return send(res, 404, { error: 'expert_not_found', message: 'Choose an expert.' });
    const brief = String(body.brief || '').trim();
    if (brief.length < 10) return send(res, 400, { error: 'brief_too_short', message: 'Give the expert a real question (at least 10 characters).' });
    if (brief.length > MAX_BRIEF) return send(res, 400, { error: 'brief_too_long', message: `Keep the brief under ${MAX_BRIEF} characters.` });
    if (!validHex32(body.paymentHash)) return send(res, 400, { error: 'bad_payment_hash', message: 'paymentHash must be a 0x-prefixed SHA-256 hex hash computed in your browser.' });
    const id = newRequestId();
    if (state.requests[id]) return send(res, 500, { error: 'id_collision' });
    const seq = ++state.seq;
    const description = `Vouch reply · ${expert.handle} · ${id}`;
    let invoice;
    try {
      invoice = await payee.newHoldInvoice({
        amountUnits: expert.priceUnits,
        description,
        paymentHash: body.paymentHash.toLowerCase(),
        expirySeconds: PAY_EXPIRY_SECONDS,
        currency: CURRENCY,
        shannonsPerUnit: SHANNONS_PER_UNIT,
      });
    } catch (err) {
      return send(res, 502, { error: 'fiber_new_invoice_failed', message: err.message });
    }
    const now = Date.now();
    const request = {
      id, seq, expertHandle: expert.handle, brief,
      askerLabel: String(body.askerLabel || '').trim().slice(0, 60) || null,
      priceUnits: expert.priceUnits, bondUnits: expert.bondUnits, currency: CURRENCY,
      paymentHash: invoice.paymentHash.toLowerCase(), invoiceAddress: invoice.invoiceAddress,
      payExpirySeconds: PAY_EXPIRY_SECONDS, replyWindowSeconds: expert.replyWindowSeconds,
      keyReleaseGraceSeconds: expert.keyReleaseGraceSeconds,
      status: 'awaiting_payment',
      createdAt: now,
      invoiceStatus: 'Open',
      heldAt: null, replyDeadlineAt: null,
      sealedAt: null, commitment: null, ciphertext: null,
      settledAt: null, revealedPreimage: null,
      releasedK: null, keyReleasedAt: null,
      cancelledAt: null, cancelReason: null,
      bondSlashed: false, bondSlash: null,
      payment: { demoWallet: false, status: null },
      evidence: { rpc: [], balances: [] },
      errors: [],
      _cancelling: false, _slashing: false,
    };
    state.requests[id] = request;
    logRpc(request, 'payee', 'new_invoice(hold)', {
      amount: unitsToShannonsHex(expert.priceUnits, SHANNONS_PER_UNIT),
      currency: CURRENCY, description, expiry: `0x${Math.floor(PAY_EXPIRY_SECONDS).toString(16)}`,
      payment_hash: invoice.paymentHash, hash_algorithm: 'sha256',
    }, {
      payment_hash: invoice.paymentHash,
      invoice_address_prefix: invoice.invoiceAddress.slice(0, 36) + '…',
      attrs: invoice.invoice?.data?.attrs ?? null,
    });
    await balanceSnapshot('created (invoice Open)', request);
    persist();
    return send(res, 201, { request: publicRequest(request) });
  }

  // single request
  m = pathname.match(/^\/api\/requests\/(req_[a-f0-9]+)(?:\/([a-z-]+))?$/);
  if (m) {
    const req = state.requests[m[1]];
    if (!req) return send(res, 404, { error: 'request_not_found' });
    const action = m[2];
    if (method === 'GET' && !action) {
      await reconcileRequest(req);
      return send(res, 200, { request: publicRequest(req) });
    }

    if (method === 'POST' && action === 'pay-demo') {
      if (req.status !== 'awaiting_payment') {
        return send(res, 409, { error: 'not_payable', message: `Request is ${req.status}.`, request: publicRequest(req) });
      }
      const today = new Date().toISOString().slice(0, 10);
      if (state.demoSpend.day !== today) state.demoSpend = { day: today, units: 0 };
      if (state.demoSpend.units + req.priceUnits > DEMO_DAILY_MAX_UNITS) {
        return send(res, 429, { error: 'demo_limit_reached', message: 'Testnet demo wallet daily cap reached. Pay the invoice from your own Fiber wallet.', request: publicRequest(req) });
      }
      try {
        const payment = await payer.sendPayment({ invoice: req.invoiceAddress });
        const paymentHash = payment?.payment_hash ?? req.paymentHash;
        logRpc(req, 'payer', 'send_payment(invoice)', { invoice_prefix: req.invoiceAddress.slice(0, 36) + '…' }, {
          payment_hash: paymentHash, status: payment?.status ?? null,
        });
        req.payment = { demoWallet: true, paymentHash, status: payment?.status ?? null, startedAt: new Date().toISOString(), label: 'testnet demo wallet (operator-funded node)' };
        const inv = await payee.waitInvoiceStatus(req.paymentHash, ['Received', 'Paid'], 10000);
        const st = invoiceStatus(inv);
        req.invoiceStatus = st;
        logRpc(req, 'payee', 'get_invoice(polled)', { payment_hash: req.paymentHash }, { status: st });
        if (st === 'Received') {
          markHeld(req);
          await balanceSnapshot('held (Received — funds encumbered in TLC)', req);
          state.demoSpend.units += req.priceUnits;
          persist();
          return send(res, 200, { ok: true, payment: { paymentHash, status: payment?.status ?? null, invoiceStatus: st }, request: publicRequest(req) });
        }
        persist();
        return send(res, 502, { error: 'invoice_not_received', message: `Invoice status is ${st}`, request: publicRequest(req) });
      } catch (err) {
        return send(res, 502, { error: 'fiber_pay_failed', message: err.message, request: publicRequest(req) });
      }
    }

    if (method === 'POST' && action === 'seal') {
      await reconcileRequest(req);
      if (req.status !== 'held') {
        return send(res, 409, { error: 'not_held', message: `Reply can only be sealed while funds are held (request is ${req.status}).`, request: publicRequest(req) });
      }
      if (Date.now() > req.replyDeadlineAt) {
        await reconcileRequest(req);
        return send(res, 409, { error: 'deadline_passed', message: 'The reply window has closed.', request: publicRequest(req) });
      }
      const body = await readBody(httpReq);
      const { ciphertextB64, ivB64, hK } = body;
      if (typeof ciphertextB64 !== 'string' || !ciphertextB64 || ciphertextB64.length > Math.ceil(MAX_REPLY_BYTES * 4 / 3) + 8) {
        return send(res, 400, { error: 'bad_ciphertext', message: 'ciphertextB64 is missing or too large.' });
      }
      let cbytes;
      try { cbytes = Buffer.from(ciphertextB64, 'base64'); } catch { return send(res, 400, { error: 'bad_ciphertext', message: 'ciphertextB64 is not base64.' }); }
      if (!cbytes.length || cbytes.length > MAX_REPLY_BYTES) return send(res, 400, { error: 'bad_ciphertext', message: 'Invalid ciphertext length.' });
      let iv;
      try { iv = Buffer.from(String(ivB64 || ''), 'base64'); } catch { iv = null; }
      if (!iv || iv.length !== 12) return send(res, 400, { error: 'bad_iv', message: 'ivB64 must decode to 12 bytes.' });
      if (!validHex32(hK)) return send(res, 400, { error: 'bad_hK', message: 'hK must be a 0x-prefixed SHA-256 hash of the reply key.' });
      const committedAt = new Date().toISOString();
      const ciphertextHash = sha256Hex(cbytes);
      const payload = commitmentPayload({ requestId: req.id, ciphertextHash, hK: hK.toLowerCase(), committedAt });
      const signature = signPayload(signing.privateKey, payload);
      req.ciphertext = { ciphertextB64, ivB64, bytes: cbytes.length };
      req.commitment = {
        alg: signing.alg,
        payload,
        signature,
        publicKeySpkiB64: signing.publicKeySpkiB64,
        ciphertextHash,
        hK: hK.toLowerCase(),
        committedAt,
      };
      req.status = 'sealed';
      req.sealedAt = Date.now();
      logRpc(req, 'gateway', 'sign_commitment', { requestId: req.id, ciphertextHash, hK: hK.toLowerCase(), committedAt }, {
        signature_prefix: signature.slice(0, 24) + '…', alg: signing.alg,
      });
      persist();
      return send(res, 200, { ok: true, request: publicRequest(req) });
    }

    if (method === 'POST' && action === 'reveal') {
      if (req.status === 'settled' && req.revealedPreimage) {
        return send(res, 200, { ok: true, alreadySettled: true, request: publicRequest(req) });
      }
      if (req.status !== 'sealed') {
        return send(res, 409, { error: 'not_sealed', message: 'A reply must be sealed before you reveal your secret.', request: publicRequest(req) });
      }
      const body = await readBody(httpReq);
      const R = String(body.R || '').toLowerCase();
      if (!validHex32(R)) return send(res, 400, { error: 'bad_preimage', message: 'R must be a 0x-prefixed 32-byte hex secret.' });
      const computed = sha256Hex(hexToBytes(R));
      if (computed !== req.paymentHash.toLowerCase()) {
        logRpc(req, 'gateway', 'verify_secret', { computed, expected: req.paymentHash }, { ok: false, error: 'hash_mismatch' });
        return send(res, 400, { error: 'hash_mismatch', message: 'sha256(R) does not match the payment hash H.' });
      }
      let settleResult;
      try {
        settleResult = await payee.settleInvoice(req.paymentHash, R);
      } catch (err) {
        logRpc(req, 'payee', 'settle_invoice', { payment_hash: req.paymentHash, payment_preimage: R }, { ok: false, error: err.message });
        return send(res, 502, { error: 'fiber_settle_failed', message: err.message, request: publicRequest(req) });
      }
      logRpc(req, 'payee', 'settle_invoice', { payment_hash: req.paymentHash, payment_preimage: R }, { ok: true, result: settleResult ?? {} });
      req.status = 'settled';
      req.settledAt = Date.now();
      req.revealedPreimage = R;
      req.invoiceStatus = 'Paid';
      try {
        const [inv, gp] = await Promise.all([
          payee.waitInvoiceStatus(req.paymentHash, ['Paid'], 6000),
          payer.waitPaymentStatus(req.paymentHash, ['Success'], 6000),
        ]);
        req.invoiceFinalStatus = invoiceStatus(inv);
        req.payment ??= {};
        req.payment.status = gp?.status ?? null;
        req.payment.preimage = gp?.payment_preimage ?? null;
        req.payment.feeShannons = gp?.fee ? Number(BigInt(gp.fee)) : 0;
        if (req.payment.status === 'Success' && req.invoiceFinalStatus === 'Paid') req.paymentFinalChecked = true;
        logRpc(req, 'payee', 'get_invoice(settled)', { payment_hash: req.paymentHash }, { status: req.invoiceFinalStatus });
        logRpc(req, 'payer', 'get_payment(settled)', { payment_hash: req.paymentHash }, { status: req.payment.status, preimage: req.payment.preimage });
      } catch { /* reconciliation will catch up */ }
      await balanceSnapshot('settled (Paid — funds moved to expert)', req);
      persist();
      return send(res, 200, { ok: true, request: publicRequest(req) });
    }

    if (method === 'POST' && action === 'release-key') {
      if (req.status !== 'settled') {
        return send(res, 409, { error: 'not_settled', message: 'The reply key is released only after payment settles.', request: publicRequest(req) });
      }
      if (req.releasedK) return send(res, 200, { ok: true, alreadyReleased: true, request: publicRequest(req) });
      const body = await readBody(httpReq);
      const K = String(body.K || '').toLowerCase();
      if (!validHex32(K)) return send(res, 400, { error: 'bad_key', message: 'K must be a 0x-prefixed 32-byte hex key.' });
      const hK = sha256Hex(hexToBytes(K));
      if (hK !== req.commitment?.hK?.toLowerCase()) {
        return send(res, 400, { error: 'key_mismatch', message: 'sha256(K) does not match the committed key hash hK.' });
      }
      req.releasedK = K;
      req.keyReleasedAt = Date.now();
      logRpc(req, 'gateway', 'release_key', { requestId: req.id, hK }, { ok: true, releasedAt: dateStr(req.keyReleasedAt) });
      persist();
      return send(res, 200, { ok: true, request: publicRequest(req) });
    }

    if (method === 'POST' && action === 'claim-bond') {
      if (req.status !== 'settled') return send(res, 409, { error: 'not_settled', message: 'Bond claim applies only after a settled payment.', request: publicRequest(req) });
      if (req.releasedK) return send(res, 409, { error: 'key_released', message: 'The expert released the reply key; bond not claimable.' });
      const eligibleAt = req.settledAt + (req.keyReleaseGraceSeconds || 60) * 1000;
      if (Date.now() < eligibleAt) return send(res, 409, { error: 'grace_active', message: 'The expert key-release grace period has not elapsed yet.', eligibleAt });
      if (req.bondSlashed) return send(res, 200, { ok: true, alreadySlashed: true, request: publicRequest(req) });
      await slashBond(req, 'key_withheld');
      persist();
      if (!req.bondSlashed) return send(res, 502, { error: 'slash_failed', message: 'Bond payment did not succeed yet; retry.', request: publicRequest(req) });
      return send(res, 200, { ok: true, request: publicRequest(req) });
    }

    if (method === 'POST' && action === 'cancel') {
      await reconcileRequest(req);
      if (req.status === 'awaiting_payment') {
        await payee.cancelInvoice(req.paymentHash).catch(() => null);
        req.status = 'cancelled';
        req.cancelReason = 'asker_cancelled_unpaid';
        req.cancelledAt = Date.now();
        persist();
        return send(res, 200, { ok: true, request: publicRequest(req) });
      }
      if (req.status !== 'held' || req.sealedAt) {
        return send(res, 409, { error: 'cannot_cancel', message: 'A request can only be cancelled before a reply is sealed while funds are held.', request: publicRequest(req) });
      }
      try {
        await payee.cancelInvoice(req.paymentHash);
        const inv = await payee.waitInvoiceStatus(req.paymentHash, ['Cancelled', 'Paid'], 5000);
        const st = invoiceStatus(inv);
        if (st !== 'Cancelled') return send(res, 409, { error: 'cancel_failed', message: `Invoice status is ${st}.` });
        req.status = 'cancelled';
        req.cancelReason = 'asker_cancelled';
        req.cancelledAt = Date.now();
        req.invoiceStatus = 'Cancelled';
        logRpc(req, 'payee', 'cancel_invoice(asker)', { payment_hash: req.paymentHash }, { ok: true, status: 'Cancelled' });
        await balanceSnapshot('cancelled by asker', req);
        persist();
        return send(res, 200, { ok: true, request: publicRequest(req) });
      } catch (err) {
        return send(res, 502, { error: 'fiber_cancel_failed', message: err.message });
      }
    }

    return send(res, 404, { error: 'unknown_action' });
  }

  // proof
  if (method === 'GET' && pathname === '/api/proof') {
    await refreshNodeInfo().catch(() => null);
    let balances = null;
    try {
      const [pc, qc] = await Promise.all([payee.listChannels(), payer.listChannels()]);
      balances = { at: new Date().toISOString(), payee: channelSummary(pc[0]), payer: channelSummary(qc[0]) };
    } catch { /* ignore */ }
    const requests = Object.values(state.requests)
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, 60)
      .map((r) => publicRequest(r));
    const counts = {
      total: requests.length,
      settled: requests.filter((r) => r.status === 'settled').length,
      cancelledGhost: requests.filter((r) => r.status === 'cancelled' && r.cancelReason === 'ghost_deadline').length,
      cancelledAsker: requests.filter((r) => r.status === 'cancelled' && r.cancelReason === 'asker_cancelled').length,
      awaiting: requests.filter((r) => r.status === 'awaiting_payment').length,
      held: requests.filter((r) => r.status === 'held').length,
      sealed: requests.filter((r) => r.status === 'sealed').length,
      slashed: requests.filter((r) => r.bondSlashed).length,
    };
    return send(res, 200, {
      at: new Date().toISOString(),
      network: { name: 'CKB Pudge testnet', currency: CURRENCY, fnnVersion: payeeInfo?.version ?? null, shannonsPerUnit: SHANNONS_PER_UNIT },
      nodes: {
        payee: { role: 'expert / invoice issuer', pubkey: payeeInfo?.pubkey ?? null, rpc: PAYEE_URL },
        payer: { role: 'asker / testnet demo wallet', pubkey: payerInfo?.pubkey ?? null, rpc: PAYER_URL },
      },
      channel: balances,
      gateway: {
        name: 'Vouch gateway',
        signingAlg: signing.alg,
        publicKeySpkiB64: signing.publicKeySpkiB64,
        commitmentPayloadFormat: 'vouch:reply-commitment:v1|requestId|ciphertextHash|hK|committedAt',
      },
      counts,
      experts: Object.values(state.experts).map(publicExpert),
      requests,
      truth: {
        real: [
          'Hold invoices created with new_invoice({payment_hash, hash_algorithm: "sha256"}) on a live FNN v0.10.1 node',
          'Payments move over a live Fiber channel on CKB Pudge testnet',
          'Settlement happens only via settle_invoice(payment_hash, preimage) called after the asker reveals R',
          'Expired holds cancel via cancel_invoice at Received, restoring channel capacity without a reverse payment',
          'Ghost and key-withheld penalties are paid as a real keysend from the expert node to the asker node',
          'Reply ciphertext commitments are signed with ECDSA P-256 and verified in the asker browser',
        ],
        labelled_testnet_aids: [
          'Fibt is testnet CKB; no real-money value',
          'The "testnet demo wallet" is an operator-funded Fiber node used so anyone can click through',
          'The bond is an operator-backed testnet reserve held on the expert node (real keysend payout, not yet a trustless CKB cell script)',
          'External Fiber wallet checkout uses the same hold invoice; the demo wallet is only a convenience payer',
          'The reply key K is stored in the expert browser until release; a single-browser demo shortcut releases it for you after settlement',
        ],
        not_yet: [
          'Mainnet funds or stablecoin pricing (RUSD)',
          'A trustless on-chain bond cell with hash-locked release and timelock slash',
          'Fiat on-ramp, mobile wallets, KYC or dispute arbitration',
          'Answer quality enforcement — the bond enforces a committed, decryptable reply, not its correctness',
        ],
      },
    });
  }

  return send(res, 404, { error: 'not_found' });
}

function serveStatic(req, res, url) {
  const dist = path.join(ROOT, 'dist');
  if (!fs.existsSync(dist)) return send(res, 404, { error: 'frontend_not_built', message: 'Run npm run build, or use the Vite dev server.' });
  let pathname = decodeURIComponent(url.pathname);
  if (pathname === '/') pathname = '/index.html';
  const filePath = path.join(dist, path.normalize(pathname).replace(/^(\.\.[/\\])+/, ''));
  if (!filePath.startsWith(dist)) return send(res, 403, { error: 'forbidden' });
  let target = filePath;
  if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) target = path.join(dist, 'index.html');
  try {
    const data = fs.readFileSync(target);
    const ext = path.extname(target);
    res.writeHead(200, { 'content-type': MIME[ext] || 'application/octet-stream', 'cache-control': ext === '.html' ? 'no-store' : 'public, max-age=3600' });
    res.end(data);
  } catch {
    send(res, 404, { error: 'not_found' });
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
  try {
    if (url.pathname.startsWith('/api')) {
      await handleApi(req, res, url);
      return;
    }
    if (req.method === 'GET' || req.method === 'HEAD') {
      serveStatic(req, res, url);
      return;
    }
    send(res, 405, { error: 'method_not_allowed' });
  } catch (err) {
    send(res, 500, { error: 'internal_error', message: err?.message || String(err) });
  }
});

async function boot() {
  try {
    await refreshNodeInfo();
    await ensurePeers();
  } catch (err) {
    console.error('[vouch] boot node info failed:', err.message);
  }
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`[vouch] gateway on http://0.0.0.0:${PORT} · payee ${PAYEE_URL} · payer ${PAYER_URL} · data ${DATA_PATH}`);
  });
  setInterval(() => { reconcileAll().catch((e) => console.error('[vouch] reconcile error', e.message)); }, SCHEDULER_MS);
  setInterval(() => { ensurePeers().catch(() => null); }, 60_000);
}

boot();
