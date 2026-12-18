# Architecture

## System context

Vouch consists of three cooperating parts:

1. **Browser application** (Vite, vanilla JS, WebCrypto) — holds the two secrets that make the guarantee work:
   the asker's preimage `R` and the expert's reply key `K`. All encryption, decryption, secret generation and
   signature verification happen here.
2. **Vouch gateway** (Node 22, ESM, zero runtime dependencies) — owns request state, calls the expert's FNN
   node, signs reply commitments with its ECDSA P-256 identity, runs the one-second wall-clock scheduler,
   records evidence, and serves the built frontend.
3. **Fibre Network nodes** — two FNN v0.10.1 nodes on CKB Pudge testnet joined by a `ChannelReady` channel.
   The **payee** node issues hold invoices and holds incoming TLCs; the **payer** node pays invoices (used as
   the clearly labelled testnet demo wallet) and receives bond keysends.

```
Browser ── HTTPS/JSON ──▶ Gateway ── JSON-RPC ──▶ Payee FNN (hold invoice, settle, cancel, keysend bond)
   ▲                        │                        ▲
   └──── WebCrypto ─────────┘                        │ Fiber channel (Fibt, Pudge testnet)
                                                     ▼
                                  Payer FNN (pays invoice, receives bond)
```

## Gateway design (`server/gateway.mjs`)

### State machine

```
                 pay-demo / wallet pays
awaiting_payment ─────────────────────▶ held ── seal ──▶ sealed ── reveal + settle ──▶ settled
      │                     │              │                  │                              │
      │ expire / cancel     │ deadline     │ asker cancel     │ (awaits reveal)              │ release K
      ▼                     ▼              ▼                  │                              ▼
expired_unpaid          cancelled     cancelled (asker)      │                        key released
                        ghost_deadline  no bond slash         │
                              │                               │ settled + grace, no K
                              ▼                               ▼
                        bond keysend slash               claim-bond keysend slash
```

Persisted fields per request include the expert handle, brief, price/bond/window terms, `paymentHash`,
`invoiceAddress`, lifecycle timestamps (`createdAt`, `heldAt`, `replyDeadlineAt`, `sealedAt`, `settledAt`,
`cancelledAt`), ciphertext and commitment, `revealedPreimage` and `releasedK` (only after their protocol steps),
payment result, bond slash record, and an evidence object with RPC entries and channel balance snapshots.

### Scheduler and reconciliation

- A single interval (`VOUCH_SCHEDULER_MS`, default 1000 ms) calls `reconcileAll()`, guarded against re-entrancy.
- `GET /api/requests/:id` also reconciles the individual request synchronously before responding, so reads are
  always current.
- Reconciliation transitions:
  - `awaiting_payment`: poll payee `get_invoice`; `Received` → `held` (sets `replyDeadlineAt` and takes a
    balance snapshot); `Open` past invoice expiry → `expired_unpaid` with `cancel_invoice`; `Cancelled` /
    `Expired` → `expired_unpaid`.
  - `held`: poll `get_invoice`; past `replyDeadlineAt` with no seal → `ghostCancel()`; `Cancelled` → cancelled.
  - `sealed`: refresh invoice status only.
  - `settled`: confirm `Paid` invoice and `Success` payment once, storing the payment preimage and fee.
  - `cancelled` ghost with a failed bond attempt and fewer than three attempts: retry the bond keysend.
- Per-request locks (`reconcileLocks`, `_cancelling`, `_slashing`) prevent concurrent double transitions inside
  the single process. All monetary state lives on Fiber; the gateway never holds funds.
- FNN has no `list_invoices`, so every `payment_hash` is persisted and reconciled after a restart.
- On startup and every 60 seconds the gateway calls `list_peers` on both nodes and reconnects them with
  `connect_peer` if the peer link is missing.

### Ghost cancellation and bond slashing

1. `cancel_invoice({ payment_hash })` is called on the payee node at the real wall-clock deadline.
2. The scheduler waits for `get_invoice` to report `Cancelled` and polls the payer `get_payment` until it
   reports `Failed` (normally `failed_error: "InvoiceCancelled"`), recording both RPC calls.
3. A balance snapshot is captured.
4. `slashBond()` sends a keysend from the payee node to the payer pubkey:
   `send_payment({ target_pubkey, amount: shannons(bondUnits), keysend: true })`, then polls `get_payment` to
   `Success`, records the payment hash/fee and captures a final balance snapshot.

The same slash path handles `claim-bond` for a settled reply whose key `K` was not released after the grace
period (`keyReleaseGraceSeconds` on the expert, default derived from the reply window).

### Evidence capture

Every request carries:

- `evidence.rpc[]` — timestamped node, method, parameters and a result summary for each call
  (`new_invoice`, `get_invoice` transitions, `send_payment`, `get_payment`, `settle_invoice`, `cancel_invoice`,
  keysend bond calls, commitment signing and key release).
- `evidence.balances[]` — channel snapshots at `created`, `held`, `settled` / `cancelled`, and `bond slashed`,
  including local/remote balances, offered/received TLC balances and pending TLC count.
- `errors[]` — gateway anomalies, if any.

`GET /api/proof` aggregates live node info, channel state, gateway signing key, counts, the expert directory and
the latest requests with their evidence.

### Persistence and secrets

- State is written atomically (`state.json.tmp` → rename) to `VOUCH_DATA_PATH` with mode `0600`.
- The gateway ECDSA P-256 key is created on first start at `VOUCH_SIGNING_KEY` (mode `0600`) and reused across
  restarts, so commitments remain verifiable while the proof page publishes the matching public key.
- Neither file is part of the repository.

### HTTP layer

- Plain `node:http` server. All `/api/*` routes emit CORS headers (`*`) so a Vercel-hosted frontend can call a
  tunnel-exposed gateway. Other GET requests serve `dist/` with SPA fallback to `index.html`.
- Request bodies are limited to 200 KiB; ciphertext to 32 KiB; briefs to 2,000 characters.
- Per-IP rate limit: 300 requests per minute.

## Fiber client (`server/fiber.mjs`)

`FiberNode` wraps JSON-RPC (`{jsonrpc:"2.0", id, method, params:[params]}`):

- `newHoldInvoice()` — `new_invoice` with hex shannons amount, `currency`, `description`, hex `expiry`,
  `payment_hash`, and **`hash_algorithm: "sha256"`** (FNN defaults to `CkbHash`, which would reject a raw
  SHA-256 preimage with `Hash mismatch`).
- `getInvoice`, `settleInvoice`, `cancelInvoice`, `sendPayment`, `keysend`, `getPayment`.
- Polling helpers `waitInvoiceStatus` and `waitPaymentStatus` with bounded timeouts and intervals.
- Channel summaries convert hex balances to numbers and expose `channel_outpoint`.
- Errors surface as `FiberRpcError` with the method and raw JSON-RPC error.

## Cryptography

| Item | Specification |
|---|---|
| Asker secret | `R`: 32 random bytes from `crypto.getRandomValues`, hex `0x…`; kept in asker localStorage |
| Payment hash | `H = SHA-256(hexToBytes(R))`; sent to gateway at creation |
| Expert reply key | `K`: 32 random bytes in expert browser; stored in expert localStorage until release |
| Key hash | `H_K = SHA-256(K)`; published at seal time |
| Reply encryption | AES-256-GCM; key = HKDF-SHA256(ikm=`K`, salt=`"vouch-reply-v1"`, info=`"reply|" + requestId`); fresh 12-byte IV per reply |
| Commitment payload | `vouch:reply-commitment:v1|requestId|ciphertextHash|hK|committedAt` |
| Ciphertext hash | `SHA-256` of decoded ciphertext bytes |
| Signature | ECDSA P-256 with SHA-256, IEEE P1363 64-byte signature (base64); gateway public key SPKI DER (base64) published |
| Verification | Asker browser: WebCrypto ECDSA verify, ciphertext hash recompute, payload canonical check; after release: `SHA-256(K)=H_K`, AES-GCM decrypt, `SHA-256(R)=H`, Fiber payment `Success` / invoice `Paid` |

Why this shape:

- Settlement requires `R`, so the gateway and the expert node cannot settle unilaterally.
- The commitment binds the expert to the exact ciphertext and key before the asker reveals anything.
- Key release after settlement is enforced by the bond rather than assumed; the commitment and `H_K` make a
  withheld reply tamper-evident.
- The gateway learns neither plaintext nor `K` before release, and never `R` before reveal.

## Frontend

- No UI framework; each view builds semantic HTML and binds handlers. Hash routing
  (`#/`, `#/ask/:handle`, `#/r/:id`, `#/r/:id/expert`, `#/proof`, `#/how`, `#/new`).
- The request view polls `/api/requests/:id` every 1.5 seconds and re-renders only when the state fingerprint
  changes, preserving an expert's draft reply while typing. Countdowns tick locally every 500 ms.
- Commitment verification and reply decryption run asynchronously in WebCrypto and update dedicated verification
  badge rows.
- Styling is a single design system in `src/style.css` (palette, serif/sans/mono type scale, cards, timeline,
  pills, proof console, responsive breakpoints); fonts are bundled locally through `@fontsource`.

## Failure handling

| Failure | Behavior |
|---|---|
| FNN RPC unreachable at request creation | `502 fiber_new_invoice_failed` with the RPC message; no request stored |
| Demo payment fails / invoice not yet Received | `502` with last invoice status; request remains payable |
| Reveal before a commitment exists | `409 not_sealed` |
| Wrong `R` at reveal | `400 hash_mismatch`; invoice stays `Received` |
| FNN `settle_invoice` rejects | `502 fiber_settle_failed` with RPC error; request stays `sealed` |
| Release key with wrong `K` | `400 key_mismatch` |
| Cancel after sealing | `409 cannot_cancel` |
| Bond keysend fails | recorded in `bondSlash` and `errors[]`; scheduler retries up to three attempts |
| Gateway restart with open holds | state reloads from JSON; scheduler reconciles via `get_invoice`; held TLCs remain on Fiber |

## Scaling notes

The current single-gateway, single-payee-node design is appropriate for testnet verification. Production would
add redundant gateway instances with a shared database, multiple payee nodes with explicit channel liquidity
sizing per concurrent hold exposure, monitoring on held TLC balances and deadlines, and a queue for scheduler
ownership to avoid duplicate bond actions.
