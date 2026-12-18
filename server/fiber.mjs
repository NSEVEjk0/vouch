/**
 * Vouch Fiber rail — real FNN JSON-RPC client (v0.10.1, CKB Pudge testnet).
 * Nothing here simulates payments: every invoice, hold, settle, cancel and
 * bond payout is a real RPC call against a running fnn node.
 */
import crypto from 'node:crypto';

export class FiberRpcError extends Error {
  constructor(method, error) {
    super(`Fiber ${method} failed: ${JSON.stringify(error)}`);
    this.name = 'FiberRpcError';
    this.method = method;
    this.rpcError = error;
  }
}

export function unitsToShannonsHex(units, shannonsPerUnit = 100_000_000) {
  const s = Math.round(Number(units) * shannonsPerUnit);
  if (!Number.isFinite(s) || s <= 0) throw new Error('Amount must be positive');
  return `0x${BigInt(s).toString(16)}`;
}

export function hexToShannons(hex) {
  if (hex === undefined || hex === null) return 0n;
  return BigInt(hex);
}

export function hexToInt(hex) {
  if (hex === undefined || hex === null) return 0;
  return Number(BigInt(hex));
}

export function toHexQuantity(n) {
  return `0x${BigInt(Math.floor(n)).toString(16)}`;
}

export function invoiceStatus(result) {
  if (!result) return 'Unknown';
  return result.status ?? result.invoice?.status ?? 'Unknown';
}

export class FiberNode {
  constructor(name, url) {
    this.name = name;
    this.url = url;
    this.nextId = 1;
    this.callLog = [];
  }

  async rpc(method, params = {}) {
    const id = this.nextId++;
    const body = JSON.stringify({ id, jsonrpc: '2.0', method, params: [params] });
    let res;
    try {
      res = await fetch(this.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
    } catch (err) {
      throw new FiberRpcError(method, { message: `node ${this.name} unreachable: ${err.message}` });
    }
    const json = await res.json().catch(() => ({}));
    if (!res.ok || json.error) throw new FiberRpcError(method, json.error ?? { message: `HTTP ${res.status}` });
    return json.result;
  }

  nodeInfo() {
    return this.rpc('node_info');
  }

  async listChannels() {
    const r = await this.rpc('list_channels');
    return r?.channels ?? [];
  }

  async listPeers() {
    const r = await this.rpc('list_peers');
    return r?.peers ?? [];
  }

  connectPeer({ pubkey, address }) {
    const p = {};
    if (pubkey) p.pubkey = pubkey;
    if (address) p.address = address;
    if (address) p.save = true;
    return this.rpc('connect_peer', p);
  }

  /** Create a real SHA-256 hold invoice: payee cannot settle without the preimage R whose hash is H. */
  async newHoldInvoice({ amountUnits, description, paymentHash, expirySeconds, currency = 'Fibt', shannonsPerUnit = 100_000_000 }) {
    const result = await this.rpc('new_invoice', {
      amount: unitsToShannonsHex(amountUnits, shannonsPerUnit),
      currency,
      description,
      expiry: toHexQuantity(expirySeconds),
      payment_hash: paymentHash,
      hash_algorithm: 'sha256',
    });
    const data = result?.invoice?.data ?? result?.invoice ?? {};
    const hash = data.payment_hash ?? result?.payment_hash;
    const addr = result?.invoice_address ?? result?.invoice?.invoice_address;
    if (!hash || !addr) throw new FiberRpcError('new_invoice', { message: 'response missing payment_hash or invoice_address' });
    return {
      invoiceAddress: addr,
      paymentHash: hash,
      invoice: result.invoice ?? null,
      raw: result,
    };
  }

  getInvoice(paymentHash) {
    return this.rpc('get_invoice', { payment_hash: paymentHash });
  }

  settleInvoice(paymentHash, paymentPreimage) {
    return this.rpc('settle_invoice', { payment_hash: paymentHash, payment_preimage: paymentPreimage });
  }

  cancelInvoice(paymentHash) {
    return this.rpc('cancel_invoice', { payment_hash: paymentHash });
  }

  sendPayment({ invoice }) {
    return this.rpc('send_payment', { invoice });
  }

  keysend({ targetPubkey, amountUnits, shannonsPerUnit = 100_000_000 }) {
    return this.rpc('send_payment', {
      target_pubkey: targetPubkey,
      amount: unitsToShannonsHex(amountUnits, shannonsPerUnit),
      keysend: true,
    });
  }

  getPayment(paymentHash) {
    return this.rpc('get_payment', { payment_hash: paymentHash });
  }

  async waitPaymentStatus(paymentHash, wanted, timeoutMs = 10000, intervalMs = 250) {
    const start = Date.now();
    let last = null;
    while (Date.now() - start < timeoutMs) {
      try {
        last = await this.getPayment(paymentHash);
        const st = last?.status;
        if (wanted.includes(st)) return last;
        if (st === 'Failed' && !wanted.includes('Failed')) return last;
      } catch { /* keep polling */ }
      await new Promise((r) => setTimeout(r, intervalMs));
    }
    return last;
  }

  async waitInvoiceStatus(paymentHash, wanted, timeoutMs = 10000, intervalMs = 250) {
    const start = Date.now();
    let last = null;
    while (Date.now() - start < timeoutMs) {
      try {
        last = await this.getInvoice(paymentHash);
        if (wanted.includes(invoiceStatus(last))) return last;
      } catch { /* keep polling */ }
      await new Promise((r) => setTimeout(r, intervalMs));
    }
    return last;
  }
}

export function newSecretHex(bytes = 32) {
  return `0x${crypto.randomBytes(bytes).toString('hex')}`;
}

export function sha256Hex(data) {
  const buf = typeof data === 'string' ? Buffer.from(data, 'utf8') : Buffer.from(data);
  return `0x${crypto.createHash('sha256').update(buf).digest('hex')}`;
}

export function channelSummary(channel) {
  if (!channel) return null;
  return {
    channel_id: channel.channel_id,
    channel_outpoint: channel.channel_outpoint ?? null,
    state: channel.state?.state_name ?? channel.state_name ?? 'Unknown',
    is_public: channel.is_public ?? null,
    enabled: channel.enabled ?? null,
    local_balance: hexToInt(channel.local_balance),
    remote_balance: hexToInt(channel.remote_balance),
    offered_tlc_balance: hexToInt(channel.offered_tlc_balance),
    received_tlc_balance: hexToInt(channel.received_tlc_balance),
    pending_tlcs: channel.pending_tlcs?.length ?? 0,
  };
}
