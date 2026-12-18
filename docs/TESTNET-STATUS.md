# Testnet status and limitations

Vouch runs on **CKB Pudge testnet** with testnet `Fibt`. Nothing is on mainnet and no real-money value moves.
This document states precisely what is real, what is a labelled testnet aid, and what is not built yet.

## Real on Pudge testnet

- Two FNN v0.10.1 nodes connected as peers over a public `ChannelReady` channel
  (`0x430f748e477bc5ce3f00d634ada15201007d37ebfdfd8ef942253543e6eef12f`, funding outpoint
  `0xb04f39a843bbc7eb8f9917ce9f0cb669d459cea1ac7e6314c83bc0f4468b28c800000000`).
- **Hold invoices** via `new_invoice` with a caller-supplied `payment_hash` and `hash_algorithm: "sha256"`.
  The payee node never receives a preimage (empty `payment_preimage` in its payment attempts).
- **Payments** over the channel: `get_invoice` reaches `Received`; the payer payment is `Inflight`; channel
  snapshots show `offered_tlc_balance` on the payer and `received_tlc_balance` on the payee increased by the
  price while both `local_balance` values remain unchanged.
- **Settlement** via `settle_invoice(H, R)` only after the asker reveals `R`: invoice `Paid`, payment `Success`
  with the preimage, payee local balance increases and payer local balance decreases by the price. A wrong
  preimage is rejected with `Hash mismatch`.
- **Expiry cancellation** via `cancel_invoice(H)` at `Received`: invoice `Cancelled`, payer payment
  `Failed / InvoiceCancelled`, channel capacity restored with no reverse payment.
- **Bond payouts** via a real keysend from the expert (payee) node to the asker (payer) node, polled to
  `Success`, for both ghost deadlines and withheld keys after the grace period.
- **Browser cryptography**: `R` and `K` are generated with WebCrypto; reply encryption and decryption use
  AES-256-GCM with HKDF-SHA256; commitments are signed with ECDSA P-256 and verified in the asker's browser.
  The reply plaintext never reaches the gateway; `R` never reaches it before reveal; `K` never reaches it
  before release.
- **Real wall-clock scheduler** for reply deadlines, bond claims and reconciliation. There is no
  `simulateDeadline` and no future-dated timestamps in the codebase.
- **Automated verification**: unit tests and a Chromium end-to-end suite drive the real UI against the live
  nodes (happy path, ghost expiry, key-withheld claim, asker cancel, invariants).

## Labelled testnet aids

These are disclosed in the interface and on the proof page:

- **Fibt** is testnet CKB and has no real-money value. Prices and bonds are shown in Fibt.
- **Testnet demo wallet.** The "Pay from testnet demo wallet" button pays from an operator-funded testnet FNN
  node so any visitor can try the full flow without setting up a Fiber wallet. It is labelled as a testnet demo
  wallet everywhere. The same hold invoice is also displayed so it can be paid from any wallet or `fnn-cli`.
- **Operator-backed bond.** Bond penalties are real keysend transfers from the expert node, backed by an
  operator-funded testnet reserve on that node. This is not yet a trustless CKB cell script with hash-locked
  release and timelock slash, and the interface never calls it trustless.
- **Single-browser demo shortcut.** When one person walks through both sides in the same browser, the asker
  page can release the locally stored `K` after settlement as the expert. Separate-device flows use the expert
  desk (`/#/r/:id/expert`); the protocol does not depend on the shortcut.
- **Hosting.** Frontend on Vercel; gateway and both FNN nodes run on a single VPS behind a Cloudflare quick
  tunnel (the gateway also serves the built app on the tunnel origin).

## Not yet built

- Mainnet funds, stablecoin pricing (RUSD), fiat on-ramp, mobile applications.
- A trustless CKB bond cell script with hash-locked release and timelock slash.
- A browser-resident WASM Fiber wallet in checkout (today: labelled demo wallet + copyable hold invoice for own
  wallets).
- Multi-tenant billing, KYC, terms, dispute arbitration and answer-quality enforcement.
- A forfeitable asker request deposit for the case where the asker withholds `R` after a reply is sealed.
- Redundant gateway/payee-node infrastructure and liquidity sizing for concurrent holds.

## What the bond enforces

It enforces that a committed, decryptable reply exists and is released:

- No sealed reply before the reply deadline → hold cancels and the bond pays the asker.
- Settled but key `K` withheld past the grace period → the asker can claim the bond.

It does not judge whether an answer is useful, truthful or high quality. Reputation — derived from real
invoice outcomes such as completed replies, on-time rate, median reply time, ghosts and slashed bond history —
represents quality.
