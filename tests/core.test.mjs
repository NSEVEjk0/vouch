import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { unitsToShannonsHex, hexToShannons, hexToInt, invoiceStatus } from '../server/fiber.mjs';
import { loadOrCreateSigningKey, commitmentPayload, signPayload, verifyPayload } from '../server/signing.mjs';
import { encryptReply, decryptReply, verifyCommitment, newSecret, sha256Hex } from '../src/lib/crypto.js';

test('amount conversion and invoice status helpers', () => {
  assert.equal(unitsToShannonsHex(2), '0xbebc200');
  assert.equal(unitsToShannonsHex(0.5), '0x2faf080');
  assert.equal(hexToShannons('0xbebc200'), 200000000n);
  assert.equal(hexToInt('0xff'), 255);
  assert.equal(invoiceStatus({ status: 'Received' }), 'Received');
  assert.equal(invoiceStatus({ invoice: { status: 'Paid' } }), 'Paid');
  assert.equal(invoiceStatus(null), 'Unknown');
  assert.throws(() => unitsToShannonsHex(0));
});

test('ECDSA commitment signatures verify and fail on tampering', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vouch-key-'));
  const key = loadOrCreateSigningKey(path.join(tmp, 'key.json'));
  const payload = commitmentPayload({
    requestId: 'req_abc123', ciphertextHash: '0x' + '1'.repeat(64), hK: '0x' + '2'.repeat(64),
    committedAt: '2026-12-17T00:00:00.000Z',
  });
  const sig = signPayload(key.privateKey, payload);
  assert.equal(verifyPayload(key.publicKeySpkiB64, payload, sig), true);
  assert.equal(verifyPayload(key.publicKeySpkiB64, payload + 'x', sig), false);
  assert.equal(verifyPayload(key.publicKeySpkiB64, payload, Buffer.alloc(64).toString('base64')), false);
  // reloading returns the same key
  const key2 = loadOrCreateSigningKey(path.join(tmp, 'key.json'));
  assert.equal(key2.publicKeySpkiB64, key.publicKeySpkiB64);
});

test('browser crypto: reply encrypt/decrypt round trip, K hash, wrong key fails', async () => {
  const reqId = 'req_roundtrip';
  const { Khex, hK, ciphertextB64, ivB64 } = await encryptReply('A sealed answer with unicode ✓ and two\nlines.', reqId);
  assert.match(Khex, /^0x[0-9a-f]{64}$/);
  assert.equal(await sha256Hex(Khex), hK);
  const out = await decryptReply(ciphertextB64, ivB64, Khex, reqId);
  assert.equal(out, 'A sealed answer with unicode ✓ and two\nlines.');
  const wrongK = newSecret();
  await assert.rejects(() => decryptReply(ciphertextB64, ivB64, wrongK, reqId));
  // different request id salts differently
  await assert.rejects(() => decryptReply(ciphertextB64, ivB64, Khex, 'req_other'));
});

test('commitment verification works across server signing and browser WebCrypto', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vouch-key-'));
  const key = loadOrCreateSigningKey(path.join(tmp, 'key.json'));
  const requestId = 'req_xcheck';
  const { Khex, hK, ciphertextB64, ivB64 } = await encryptReply('cross-checked reply', requestId);
  void Khex; void ivB64;
  const ctHash = await sha256Hex(Buffer.from(ciphertextB64, 'base64'));
  const committedAt = new Date().toISOString();
  const payload = commitmentPayload({ requestId, ciphertextHash: ctHash, hK, committedAt });
  const signature = signPayload(key.privateKey, payload);
  const commitment = {
    alg: 'ECDSA-P256-SHA256', payload, signature, publicKeySpkiB64: key.publicKeySpkiB64,
    ciphertextHash: ctHash, hK, committedAt,
  };
  const ok = await verifyCommitment(commitment, ciphertextB64);
  assert.deepEqual(ok, { signature: true, ciphertextHash: true, payload: true });
  // tampered ciphertext breaks the hash check
  const tampered = Buffer.from(ciphertextB64, 'base64');
  tampered[0] ^= 0xff;
  const bad = await verifyCommitment(commitment, tampered.toString('base64'));
  assert.equal(bad.ciphertextHash, false);
  // tampered payload breaks the signature
  const badPayload = { ...commitment, payload: payload.replace(requestId, 'req_hacked') };
  const bad2 = await verifyCommitment(badPayload, ciphertextB64);
  assert.equal(bad2.signature, false);
});

test('preimage/hash relation matches FNN sha256 hold invoices', async () => {
  const R = newSecret();
  const H = await sha256Hex(R);
  assert.match(R, /^0x[0-9a-f]{64}$/);
  assert.equal(H.length, 66);
  const nodeH = '0x' + crypto.createHash('sha256').update(Buffer.from(R.slice(2), 'hex')).digest('hex');
  assert.equal(H, nodeH);
});
