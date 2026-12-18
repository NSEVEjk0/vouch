# Vouch

**Paid replies, guaranteed by the payment itself.**

Vouch is a hold-invoice paid-reply guarantee built on **CKB Fiber**. An asker's payment stays locked in their
own Fiber channel until an expert seals an encrypted reply; only the asker's secret can release the payment, a
ghost cancels the hold itself, and a bond pays the asker when a reply is missed or a committed reply key is
withheld.

- **Live application:** https://vouch-fiber.vercel.app
- **Live proof console:** https://vouch-fiber.vercel.app/#/proof
- **Protocol overview:** https://vouch-fiber.vercel.app/#/how
- **Source:** https://github.com/NSEVEjk0/vouch (MIT)
- **Network:** CKB Pudge testnet · Fibt (testnet CKB) · FNN v0.10.1

---

## Overview

Paid advice has a payment problem: the asker pays first and hopes. Card pre-authorizations are expensive and
cannot be cancelled for free, payment links move money once, and typical escrow demos keep the payment preimage
on a server — so "held" is a database flag and "answered" is a button.

Vouch makes the guarantee structural at the payment rail:

| Step | What happens | Fiber mechanism |
|---|---|---|
| **1. Lock** | The asker's browser generates a 32-byte secret `R` and sends only `H = SHA-256(R)`. The expert's node issues a hold invoice on `H`. When the asker pays, `get_invoice` reaches `Received`: funds are encumbered as a held TLC in the asker's channel and the expert's spendable balance is unchanged. | `new_invoice({ payment_hash: H, hash_algorithm: "sha256" })` |
| **2. Seal** | The expert's browser generates a fresh reply key `K`, encrypts the reply with AES-256-GCM under an HKDF-SHA256 key, and publishes only ciphertext `C`, its IV and `H_K = SHA-256(K)`. The gateway signs a commitment (`ECDSA P-256`) to `{requestId, ciphertextHash, hK, committedAt}`. | Signed commitment; `K` stays on device |
| **3. Reveal** | The asker's browser verifies the commitment, then reveals `R`. The gateway checks `SHA-256(R) = H` and calls `settle_invoice(H, R)`. Funds move, the invoice becomes `Paid`, and the payment reaches `Success` with the preimage visible. | `settle_invoice(H, R)` |
| **4. Unlock** | After settlement the expert releases `K`. The asker verifies `SHA-256(K) = H_K`, decrypts `C` in the browser, and confirms the signed commitment and payment status. | Browser WebCrypto verification |
| **On ghost** | At the wall-clock reply deadline with no sealed reply, the gateway calls `cancel_invoice(H)` on the `Received` hold. FNN returns the invoice to `Cancelled` and the payment to `Failed / InvoiceCancelled`; capacity returns to the asker with no reverse payment. The expert's bond is paid to the asker via a real keysend. | `cancel_invoice(H)` + `send_payment(keysend)` |
| **On withheld key** | If settlement happened but `K` is not released after the grace period, the asker claims the bond; the same real keysend payout runs from the expert node to the asker node. | `send_payment(keysend)` |

```mermaid
sequenceDiagram
    participant A as Asker browser (holds R)
    participant G as Vouch gateway
    participant E as Expert node + browser (holds K)
    participant F as Fiber channel (Pudge)
    A->>G: brief + H = SHA-256(R)
    G->>E: new_invoice(payment_hash=H, hash_algorithm=sha256)
    E-->>G: invoice address on H
    A->>F: pay hold invoice
    F-->>E: get_invoice → Received (held TLC)
    E->>G: ciphertext C + IV + H_K
    G->>G: sign ECDSA commitment over (requestId, SHA-256(C), H_K, committedAt)
    G-->>A: C + signed commitment
    A->>A: verify signature + hashes
    A->>G: reveal R
    G->>F: settle_invoice(H, R)
    F-->>E: Paid / Success, funds move
    E->>G: release K (after settlement)
    A->>A: check SHA-256(K)=H_K, decrypt C, verify commitment
```

If the reply window expires before a commitment exists, the gateway cancels the hold (`Received → Cancelled`),
restores channel capacity without a reverse payment, and sends the bond as a keysend from the expert node.

---

## Product surfaces

- **Home (`/`)** — product overview, live hold docket, failure matrix and expert directory.
- **Expert page (`/#/ask/:handle`)** — profile, terms (price, reply window, bond), live reputation statistics
  and the brief form. The browser generates `R`, stores it locally and submits only `H`.
- **Request page (`/#/r/:id`)** — payment timeline (`Open → Received → Sealed → Settled → Unlocked`), signed
  commitment verification in WebCrypto, reveal action, decrypted reply with six verification checks, and
  per-request protocol evidence (raw RPC calls and channel balance snapshots).
- **Expert desk (`/#/r/:id/expert`)** — write and seal a reply (encryption happens in the browser), release
  `K` after settlement; shows deadline countdown and slash outcome if the window lapses.
- **Proof console (`/#/proof`)** — live node and channel state, gateway signing key, real/testnet-aid/not-built
  matrix, request proofs with expandable RPC logs and balance snapshots.
- **Protocol page (`/#/how`)** — state machine, threat model, failure matrix and FAQ.
- **Create your page (`/#/new`)** — publish a Vouch page with price, reply window and bond.

---

## Architecture

```
┌────────────────────────────┐        ┌──────────────────────────────┐
│ Browser (Vite SPA)         │  HTTPS │ Vouch gateway (Node 22)      │
│  · R and K generated here  │───────▶│  · request state machine     │
│  · AES-256-GCM + HKDF      │  JSON  │  · ECDSA P-256 commitments   │
│  · ECDSA verify (WebCrypto)│◀───────│  · 1s wall-clock scheduler   │
└────────────────────────────┘        │  · JSON store + evidence log │
                                      │  · static hosting of dist/   │
                                      └──────────┬───────────────────┘
                                                 │ JSON-RPC
                          ┌──────────────────────┴─────────────────────┐
                          ▼                                            ▼
               ┌─────────────────────┐                     ┌─────────────────────┐
               │ Payee FNN v0.10.1   │                     │ Payer FNN v0.10.1   │
               │ expert / issuer     │◀── Fiber channel ──▶│ asker / demo wallet │
               │ RPC :8237           │   ChannelReady      │ RPC :8227           │
               └─────────────────────┘                     └─────────────────────┘
```

| Component | Responsibility |
|---|---|
| `server/gateway.mjs` | HTTP API, state transitions, wall-clock scheduler, bond slashing, peer reconnection, persisted JSON store, RPC/balance evidence capture, static serving of the built SPA |
| `server/fiber.mjs` | FNN JSON-RPC client: hold invoice creation, invoice polling, settlement, cancellation, invoice and keysend payments, payment polling, channel summaries |
| `server/signing.mjs` | Gateway ECDSA P-256 identity and canonical commitment payload/signature |
| `src/lib/crypto.js` | Browser WebCrypto: `R`/`K` generation, SHA-256, HKDF-SHA256, AES-256-GCM encrypt/decrypt, ECDSA commitment verification |
| `src/views/*` | Home, expert page, request page + expert desk, proof console, protocol page, onboarding |
| `tests/core.test.mjs` | Unit tests: crypto round trip, server-sign ↔ browser-verify cross-check, hashing and amount helpers |
| `scripts/e2e.mjs` | Chromium end-to-end suite against the live gateway and FNN nodes |

Detailed design: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) · Protocol and trust model:
[`docs/PROTOCOL.md`](docs/PROTOCOL.md).

---

## Repository layout

```
.
├── index.html                  Vite entry
├── src/
│   ├── main.js                 hash router and shell
│   ├── style.css               design system
│   ├── lib/                    api.js · crypto.js · ui.js
│   └── views/                  home · ask · request (asker + expert desk) · proof · how · newExpert · notfound
├── server/
│   ├── gateway.mjs             API, state machine, scheduler, evidence, static hosting
│   ├── fiber.mjs               FNN JSON-RPC client
│   └── signing.mjs             ECDSA commitment identity
├── tests/core.test.mjs         unit tests (node --test)
├── scripts/e2e.mjs             browser + real-Fiber end-to-end suite
├── docs/
│   ├── ARCHITECTURE.md         components, state machine, persistence, scheduler, crypto
│   ├── PROTOCOL.md             exact FNN calls, invariants, trust model, limitations
│   ├── OPERATIONS.md           topology, environment, restart/tunnel procedures
│   ├── TESTNET-STATUS.md       real vs. labelled testnet aids vs. not yet built
│   ├── VERIFICATION.md         recorded live-run evidence
│   └── evidence/               live-proof-evidence.json (raw RPC + balance snapshots)
├── .env.example                gateway + frontend environment reference
├── .github/workflows/ci.yml    unit tests + production build
└── LICENSE                     MIT
```

---

## Local development

### Prerequisites

- Node.js 22+
- Two FNN v0.10.1 nodes on CKB Pudge testnet, connected as peers, with an open `ChannelReady` channel and
  outbound liquidity from the payer node to the payee node. Default local RPC endpoints are
  `http://127.0.0.1:8237` (payee / invoice issuer) and `http://127.0.0.1:8227` (payer / asker wallet).
- Neither node needs to hold any asker preimage. The payee node only needs to support
  `new_invoice` with `payment_hash` and `hash_algorithm: "sha256"`.

### Setup

```bash
git clone https://github.com/NSEVEjk0/vouch.git
cd vouch
npm install
cp .env.example .env.local   # optional: defaults match the local node topology
npm run build                # builds the SPA into dist/
npm run gateway              # gateway on :8790, serves dist/ and /api
```

Open http://127.0.0.1:8790.

For frontend hot reload, run `npm run dev` (Vite on `:5290`, proxying `/api` to `:8790`).

### Configuration

Gateway (environment variables; defaults in parentheses):

| Variable | Purpose |
|---|---|
| `PORT` (`8790`) | Gateway listen port |
| `VOUCH_PAYEE_RPC` (`http://127.0.0.1:8237`) | Expert / invoice-issuer FNN node RPC |
| `VOUCH_PAYER_RPC` (`http://127.0.0.1:8227`) | Asker / demo-wallet FNN node RPC |
| `VOUCH_DATA_PATH` (`/root/vouch-data/state.json`) | Persisted JSON state |
| `VOUCH_SIGNING_KEY` (`/root/vouch-data/signing-key.json`) | Gateway ECDSA P-256 key file (created on first start) |
| `VOUCH_CURRENCY` (`Fibt`) | Fiber invoice currency |
| `VOUCH_SHANNONS_PER_UNIT` (`100000000`) | Shannons per displayed Fibt unit |
| `VOUCH_SCHEDULER_MS` (`1000`) | Reconciliation / expiry scheduler interval |
| `VOUCH_DEMO_DAILY_MAX_UNITS` (`60`) | Daily cap for the labelled testnet demo wallet |
| `VOUCH_PAY_EXPIRY_SECONDS` (`900`) | Hold invoice payment expiry |
| `VOUCH_PEER_N1_TO_N2` / `VOUCH_PEER_N2_TO_N1` | Multiaddrs used to reconnect the two FNN peers |

Frontend build:

| Variable | Purpose |
|---|---|
| `VITE_API_URL` | Gateway origin for split deployments (e.g. Vercel frontend + tunnel gateway). Leave unset when the gateway serves `dist/` itself. |

---

## API reference

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/health` | Gateway and node health, channel balances, signing public key |
| `GET` | `/api/experts` | List Vouch pages with live reputation statistics |
| `POST` | `/api/experts` | Create a Vouch page (`name`, `handle?`, `role`, `bio`, `priceUnits`, `replyWindowSeconds`, `bondUnits`) |
| `GET` | `/api/experts/:handle` | Single expert profile and statistics |
| `POST` | `/api/requests` | Create request + hold invoice: `{ expertHandle, brief, paymentHash }` |
| `GET` | `/api/requests` | Recent requests with proof summaries |
| `GET` | `/api/requests/:id` | Reconciled request state, evidence and computed permissions |
| `POST` | `/api/requests/:id/pay-demo` | Pay the hold invoice from the labelled testnet demo wallet |
| `POST` | `/api/requests/:id/seal` | Publish ciphertext commitment: `{ ciphertextB64, ivB64, hK }` |
| `POST` | `/api/requests/:id/reveal` | Verify `SHA-256(R)=H` and settle: `{ R }` |
| `POST` | `/api/requests/:id/release-key` | Release reply key after settlement: `{ K }` |
| `POST` | `/api/requests/:id/claim-bond` | Claim bond for a withheld key after grace |
| `POST` | `/api/requests/:id/cancel` | Cancel an unpaid invoice or an unsealed held request |
| `GET` | `/api/proof` | Live node/channel state, counts, truth matrix and request evidence |

Request states: `awaiting_payment → held → sealed → settled`, with terminal `cancelled` (`ghost_deadline`,
`asker_cancelled`, `asker_cancelled_unpaid`) and `expired_unpaid`.

---

## Testing

```bash
npm test        # 5 unit tests (node --test)
npm run e2e     # 27 browser + real-Fiber checks against a running gateway and nodes
```

- **Unit tests** cover amount/status helpers, ECDSA commitment signing and tamper detection, browser
  encrypt/decrypt round trips with wrong-key and wrong-request-id rejection, cross-verification between the
  Node signing module and browser WebCrypto, and the `SHA-256(R) = H` preimage relation.
- **End-to-end tests** launch Chromium and drive the real UI: create a request with browser-generated `R`, pay
  the labelled demo wallet, seal a reply in the expert desk, verify the commitment in the asker browser, reveal
  and settle, release `K`, decrypt and check all badges; a real 10-second expiry produces `Cancelled` /
  `InvoiceCancelled` and a successful keysend bond payout; a withheld key is claimed and slashed; an asker
  cancel returns the hold without a slash; the proof console renders all evidence. The suite writes
  `docs/evidence/live-proof-evidence.json` and screenshots under `shots/`.

Recorded live evidence: [`docs/VERIFICATION.md`](docs/VERIFICATION.md).

---

## Deployment

The production topology used by the live deployment:

- **Frontend:** Vercel static deployment built with `VITE_API_URL` pointing at the gateway origin.
- **Gateway:** Node 22 on a VPS serving `/api` and the built SPA, backed by two local FNN nodes and exposed via
  a Cloudflare tunnel; the gateway also reconnects the FNN peers if they restart.
- **Secrets:** the gateway signing key and state file live outside the repository (`/root/vouch-data/`,
  mode `0600`) and are never committed. `.env.production` is local-only.

Operations and recovery procedures: [`docs/OPERATIONS.md`](docs/OPERATIONS.md).

---

## Security model

- **Asker-held preimage.** `R` exists only in the asker's browser until reveal. Neither the gateway nor the
  expert node can settle a hold without it.
- **Commit before reveal.** The interface asks the asker to reveal `R` only after a signed commitment to
  ciphertext `C` and `H_K` verifies in WebCrypto. The reveal handler re-verifies before sending.
- **Reply confidentiality.** The reply plaintext never reaches the gateway. Encryption and decryption happen in
  the browsers with AES-256-GCM keys derived via HKDF-SHA256 from a fresh random `K`.
- **Bond scope.** The bond enforces release of a committed, decryptable reply, not answer quality. Reputation
  is computed from real invoice outcomes (completed replies, on-time rate, median reply time, ghosts, slashes).
- **No mock rail.** The product path has no simulated payment rail, no simulated deadline and no
  operator-funded "stranger" role-play without disclosure. See [`docs/TESTNET-STATUS.md`](docs/TESTNET-STATUS.md).

Security reports: see [`SECURITY.md`](SECURITY.md).

---

## Limitations and roadmap

Current limits (documented in [`docs/TESTNET-STATUS.md`](docs/TESTNET-STATUS.md)):

- CKB Pudge testnet and Fibt only; no mainnet funds or stablecoin pricing.
- The labelled testnet demo wallet is an operator-funded Fiber node; the hold invoice is also shown for
  payment from any wallet.
- Bond penalties are real keysend transfers backed by an operator-funded testnet reserve on the expert node,
  not yet a trustless CKB cell script.
- The single-browser demo shortcut can release the locally stored `K` after settlement; separate-device flows
  use the expert desk.
- Answer quality is not enforceable by the bond; it is covered by reputation.
- An asker who withholds `R` after a sealed reply leaves the expert unpaid; a small forfeitable request deposit
  is the planned mitigation.

Roadmap: a CKB bond cell with hash-locked release and timelock slash; redundant cloud-hosted FNN nodes and
liquidity sizing; an embedded/passkey browser wallet in checkout; stablecoin pricing; request deposits; queue
analytics for experts; and underwritten bond limits based on completed-reply history.

---

## License

MIT — see [`LICENSE`](LICENSE).
