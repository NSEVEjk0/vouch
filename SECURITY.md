# Security policy

## Reporting a vulnerability

Report suspected vulnerabilities privately through GitHub's **Report a vulnerability** advisory form on this
repository (Security → Advisories → Report a vulnerability). Please include reproduction steps, affected
component and impact. Do not open a public issue for security reports.

## Scope

In scope:

- The Vouch gateway (`server/gateway.mjs`, `server/fiber.mjs`, `server/signing.mjs`) and its HTTP API.
- The browser cryptographic implementation and verification logic (`src/lib/crypto.js`).
- Protocol logic: hold invoice lifecycle, commitment verification, reveal/settlement gating, key release,
  bond claims and cancellation behaviour.

Out of scope: the FNN node software itself, CKB Pudge testnet, and the hosted testnet deployment's operator-run
demo wallet and reserve keys.

## Design properties reviewers should verify

- `settle_invoice` is only reachable after verifying `SHA-256(R) = paymentHash`, and `reveal` requires a stored
  reply commitment.
- `release_key` verifies `SHA-256(K) = H_K` and only works after settlement; `seal` only works while funds are
  held and before the reply deadline.
- Commitments are signed over the canonical payload
  `vouch:reply-commitment:v1|requestId|ciphertextHash|hK|committedAt` with an ECDSA P-256 key whose private key
  is stored outside the repository (mode `0600`).
- The asker browser verifies signature, ciphertext hash and payload before allowing reveal.
- Bond claims require a settled request, no released key and an elapsed grace period; the payout is a real
  keysend recorded with its payment hash.

## Known limitations (testnet)

- Everything is on CKB Pudge testnet in Fibt; no real funds are at risk.
- The bond is operator-backed on the expert node rather than a trustless on-chain script.
- The hosted gateway runs as a single process with JSON persistence; multi-instance coordination, independent
  audit and mainnet hardening are future work.
