/**
 * Gateway signing identity: ECDSA P-256 (SHA-256). Commitments are signed with
 * an IEEE P1363 signature (64-byte r||s) so browsers can verify them with
 * WebCrypto. The private key never leaves the gateway.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export function loadOrCreateSigningKey(filePath) {
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (raw.privateKeyPem && raw.publicKeySpkiB64) {
      return {
        privateKey: crypto.createPrivateKey(raw.privateKeyPem),
        privateKeyPem: raw.privateKeyPem,
        publicKeySpkiB64: raw.publicKeySpkiB64,
        alg: 'ECDSA-P256-SHA256',
        createdAt: raw.createdAt,
      };
    }
  } catch { /* generate below */ }
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const publicKeySpkiB64 = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  const doc = { alg: 'ECDSA-P256-SHA256', privateKeyPem, publicKeySpkiB64, createdAt: new Date().toISOString() };
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(doc, null, 2), { mode: 0o600 });
  return {
    privateKey: crypto.createPrivateKey(privateKeyPem),
    privateKeyPem,
    publicKeySpkiB64,
    alg: 'ECDSA-P256-SHA256',
    createdAt: doc.createdAt,
  };
}

export function commitmentPayload({ requestId, ciphertextHash, hK, committedAt }) {
  return `vouch:reply-commitment:v1|${requestId}|${ciphertextHash}|${hK}|${committedAt}`;
}

/** Sign a UTF-8 payload with ECDSA P-256 SHA-256, returning base64 IEEE-P1363 signature. */
export function signPayload(privateKey, payload) {
  return crypto.sign('sha256', Buffer.from(payload, 'utf8'), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64');
}

export function verifyPayload(publicKeySpkiB64, payload, signatureB64) {
  try {
    const key = crypto.createPublicKey({ key: Buffer.from(publicKeySpkiB64, 'base64'), format: 'der', type: 'spki' });
    return crypto.verify('sha256', Buffer.from(payload, 'utf8'), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(signatureB64, 'base64'));
  } catch {
    return false;
  }
}
