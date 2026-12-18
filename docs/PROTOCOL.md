# Vouch protocol

## Roles and secrets

| Party | Knows | Never sees before the protocol calls for it |
|---|---|---|
| Asker (browser) | `R` (32 random bytes), brief | — |
| Gateway | `H = SHA-256(R)`, `C`, `IV`, `H_K`, commitment signature, public invoice state | `R` before reveal; `K` before release |
| Expert (browser + payee node) | reply plaintext, fresh key `K`, `H_K` | `R` until the asker reveals it (preimage becomes public on settlement) |
| Fiber / CKB Pudge | channel balances, hold invoice on `H`, settlement | — |

## Flow with exact FNN calls

Let `R ∈ {0,1}^256`, `H = SHA-256(R)` (0x-prefixed hex). All hashes in the product use SHA-256.

1. **Create request (asker browser → gateway)**
   - Browser sends only `{ expertHandle, brief, paymentHash: H }`. `R` is saved in localStorage on the asker's
     device and never transmitted at creation.
   - Gateway calls payee node:
     ```json
     {"method":"new_invoice","params":[{
       "amount":"0xbebc200","currency":"Fibt","description":"Vouch reply · nadia · req_…",
       "expiry":"0x384","payment_hash":"0x…","hash_algorithm":"sha256"
     }]}
     ```
     `new_invoice` with `payment_hash` (and no preimage) creates a **hold invoice**: the payee node must accept
     the incoming TLC and hold it until `settle_invoice` supplies the preimage. The invoice address is shown
     to the asker.
2. **Payment (asker pays the invoice)**
   - The asker can pay with their own Fiber wallet, or click the clearly labelled **testnet demo wallet**
     button (operator-funded payer node) which calls `send_payment({invoice})`.
   - Payee `get_invoice(H)` moves `Open → Received`. At that moment:
     - `get_payment(H)` on the payer = `Inflight` (funds encumbered).
     - Channel snapshot: payer `offered_tlc_balance += amount`, payee `received_tlc_balance += amount`;
       both spendable `local_balance` values are unchanged.
   - Gateway transitions the request to `held`, sets `replyDeadlineAt = now + replyWindowSeconds`, and records
     a balance snapshot in evidence.
3. **Seal reply (expert browser → gateway)**
   - Browser generates `K` (32 random bytes). Derives an AES-256-GCM key:
     `HKDF-SHA256(ikm=K, salt="vouch-reply-v1", info="reply|" + requestId)`.
   - Encrypts the reply with a fresh 12-byte IV → `C`. Computes `H_K = SHA-256(K)`.
   - Sends `{ ciphertextB64, ivB64, hK }`. `K` is stored in the expert's browser localStorage.
   - Gateway computes `ciphertextHash = SHA-256(C bytes)`, builds
     `payload = "vouch:reply-commitment:v1|" + requestId + "|" + ciphertextHash + "|" + hK + "|" + committedAt`,
     signs it with the gateway ECDSA P-256 key (IEEE P1363 signature, base64), and stores
     `commitment = { alg, payload, signature, publicKeySpkiB64, ciphertextHash, hK, committedAt }`
     alongside `C` and IV. Request transitions to `sealed`.
4. **Verify & reveal (asker browser → gateway)**
   - Asker browser imports the gateway SPKI public key and verifies the ECDSA signature over `payload`;
     recomputes `SHA-256(C bytes)` and compares to `ciphertextHash`; checks payload fields. All three checks
     must pass before the reveal button is enabled (the handler re-checks).
   - Asker sends `{ R }`. Gateway verifies `SHA-256(hexToBytes(R)) === H`, then calls
     `settle_invoice({ payment_hash: H, payment_preimage: R })`.
   - FNN returns success → `get_invoice(H) = Paid`; payer `get_payment(H) = Success` with
     `payment_preimage = R`; channel snapshot: payee `local_balance += amount`, payer `local_balance -= amount`,
     TLC balances return to baseline. Request transitions to `settled`; `R` is stored publicly.
5. **Release key & decrypt (expert browser → gateway → asker browser)**
   - Expert browser sends `{ K }` to `release-key` only after the request is `settled`. Gateway checks
     `SHA-256(hexToBytes(K)) === hK`, stores `releasedK`.
   - Asker browser checks `SHA-256(K) = H_K`, derives the AES-GCM key, decrypts `C`, verifies
     `SHA-256(R) = H`, and confirms the Fiber payment status `Success` / invoice `Paid`.
6. **Ghost (real wall-clock deadline, no commitment)**
   - Gateway scheduler runs every second. When `now > replyDeadlineAt` and the request is still `held`, it calls
     `cancel_invoice({ payment_hash: H })` on the payee node.
   - `get_invoice(H) = Cancelled`; payer `get_payment(H) = Failed` with `failed_error = InvoiceCancelled`;
     channel capacity is restored with no reverse payment.
   - Gateway then sends the bond penalty from the expert (payee) node via
     `send_payment({ target_pubkey: payerPubkey, amount: bondAmountShannons, keysend: true })` and polls
     `get_payment` to `Success`. Request is `cancelled` (`cancelReason = ghost_deadline`), `bondSlashed = true`.
7. **Key withheld**
   - If `settled` and no `releasedK` after `keyReleaseGraceSeconds`, the asker can call `claim-bond`. Gateway
     performs the same real keysend slash from the payee node to the payer node, recording `reason = key_withheld`.

## Why FNN v0.10.1 needs `hash_algorithm: "sha256"`

FNN's `new_invoice` defaults to `CkbHash`. Passing a `payment_hash` without `hash_algorithm: "sha256"` creates a
hold invoice whose preimage check uses the default algorithm; `settle_invoice` with a raw SHA-256 preimage then
fails with `Hash mismatch`. Vouch explicitly sets `hash_algorithm: "sha256"`; verified on the live nodes (wrong
preimage → `Hash mismatch`; correct `R` → `Paid`).

Also verified on the live nodes: despite the `fnn-cli` help text saying invoices can only be cancelled while
`Open`, **`cancel_invoice` succeeds on a `Received` hold invoice** in v0.10.1 — the invoice becomes `Cancelled`
and the payer payment becomes `Failed / InvoiceCancelled`. That is the refund mechanism.

## Trust model & limitations

- **Asker-held preimage.** Neither the gateway nor the expert node can settle without `R`. Compromising the
  gateway can leak data or deny service, but cannot move held funds to the expert.
- **Commitment before reveal.** The asker is asked to reveal `R` only after ciphertext + `H_K` + a valid signed
  commitment exist. If the expert never seals, the asker does not reveal; the hold expires and cancels.
- **Bond scope.** The bond enforces release of a committed, decryptable reply. It cannot judge answer quality;
  reputation (completed replies, on-time rate, median reply time, ghosts, slashes) covers that.
- **Key withholding.** A settled expert could refuse to release `K`; the bond claim after the grace period is
  the remedy. The commitment signature + `H_K` make the withheld reply ciphertext tamper-evident.
- **Asker withholding R.** If the asker never reveals after a seal, the hold cannot settle and eventually
  expires back to the asker; the expert is unpaid. Mitigation on the roadmap: a small forfeitable request deposit.
- **Testnet aids.** The demo payer is an operator-funded testnet Fiber node, clearly labelled; the bond is an
  operator-backed testnet reserve on the expert node (real keysend payout, not yet a trustless CKB cell script).
  Nothing is on mainnet.
- **Single payee node.** Production requires redundant cloud-hosted payee nodes and liquidity sizing for
  concurrent holds; FNN has no `list_invoices`, so the gateway persists every `payment_hash` and reconciles
  after restart.
