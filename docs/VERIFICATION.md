# Verification record — CKB Pudge testnet

Captured from the running gateway and the two live FNN v0.10.1 nodes on CKB Pudge testnet (Fibt).
Machine-readable evidence with every raw RPC call and channel balance snapshot:
[`evidence/live-proof-evidence.json`](evidence/live-proof-evidence.json). The same data is served live at
`GET /api/proof` and rendered at `/#/proof`.

## Network and channel

| Field | Value |
|---|---|
| Network | CKB Pudge testnet |
| Currency | Fibt (1 Fibt = 100,000,000 shannons) |
| FNN version | 0.10.1 |
| Hold hash algorithm | sha256 (explicit; FNN default CkbHash) |
| Channel | `0x430f748e477bc5ce3f00d634ada15201007d37ebfdfd8ef942253543e6eef12f` |
| Funding outpoint | `0xb04f39a843bbc7eb8f9917ce9f0cb669d459cea1ac7e6314c83bc0f4468b28c800000000` |
| Payee node (expert / issuer) | `03ffecf86b900d6e2f04a43321d3d993463e0c18bc8d7f5be6ade7d079a4a98d53` |
| Payer node (asker / demo wallet) | `0371a8e875ccb1e37fe3f0d038e4bb2480aa199ad5ba03246fca4a0181b9634392` |

## Recorded flows

| Request | Flow | Result | Payment hash H | Preimage R | Commitment ciphertext hash | Bond slash |
|---|---|---|---|---|---|---|
| `req_261324edf3c7` | Happy path (Nadia, 2 Fibt) | `settled` — `Paid` / `Success`, reply decrypted with 6/6 checks | `0xff7940cbf36b830aa6ad8657cdfd0bfad9627b14190af43ab1621cef356db06e` | `0x847f1d42590215424c8d0258cd5f58ee1cc1efee1032f1b1035b3151c5f4f4da` | `0xd48b69ce57375686a8f8b9d7960bf372852c2c07e74abe0607138c0baa0723b8` | — |
| `req_e4394c9efa7b` | Ghost (Ghost Test, 10s window, 1 Fibt) | `cancelled · ghost_deadline` — `Cancelled` / `Failed InvoiceCancelled`; 1 Fibt bond paid by keysend | `0xb1c597e0ddec14cc0c0baf3ecd784e6b0ba5b2a53a526d9971f2a43c69105e42` | — | — | `0x7175d5372379400f369b1c08d8e5fa02e488365aafa90ffd1bf0c89fa36f145f` |
| `req_0c6c73ef2f0c` | Key withheld (Claim Test, 1 Fibt) | `settled`, K withheld past grace → bond claim `key_withheld` paid by keysend | `0x1b7b2c73d57f65820ae385296845ad5f375448806018a6e1b4e4dbd2fa015a29` | `0xbefd5c7465cd47bf3fa8e5aad6d2482656a8e53d19f960eff1b1e7d785bee90c` | `0xe5ed26e11fc109df1f669291b15801d14b85d9c6846217d361cf0fbb7b9f3329` | `0x408df699b9ba15ace815af4a91e13bfc40ba8cef8ade33465070f3e9e489fbd1` |
| `req_130bc9e76df5` | Asker cancel (Nadia, before seal) | `cancelled · asker_cancelled` — hold returned, no bond slash | `0xdc304777b7b415fca94ba8fd9e2ca3fcc980e2ad2d192f56fce834bd8b6169c8` | — | — | — |

### Balance deltas observed

- **Held:** payer `offered_tlc_balance` and payee `received_tlc_balance` each increase by the price; both
  `local_balance` values unchanged. Pending TLC count increases by one.
- **Settled:** payee `local_balance` +2 Fibt, payer `local_balance` −2 Fibt; TLC balances return to baseline;
  pending TLC count returns to baseline.
- **Ghost cancel + bond:** after cancel, TLC balances return to baseline with no net transfer of the principal.
  Bond keysend moves 1 Fibt from payee `local_balance` to payer `local_balance`.
- **Key-withheld claim:** 1 Fibt moves from payee `local_balance` to payer `local_balance` via keysend.

## Automated test results

- `npm test` — 5 unit tests passing: amount/status helpers, ECDSA commit sign/verify with tamper rejection,
  browser AES-256-GCM/HKDF encrypt-decrypt round trip with wrong-key rejection, server-sign ↔ browser-WebCrypto
  cross-verification, and `SHA-256(R) = H`.
- `npm run e2e` — 27 checks passing in Chromium against the live gateway and nodes:
  - browser-generated `R` kept locally; hold invoice `Open` with SHA-256 payment hash;
  - demo wallet payment reaches `Received`; held TLC recorded with expert spendable balance unchanged;
  - reply sealed with ciphertext + commitment and plaintext absent from gateway state; `K` held in expert
    browser;
  - asker browser verifies commitment (3/3 badges) and reveal settles (`Paid` / `Success`, `SHA-256(R)=H`,
    channel balances move by price);
  - key release and browser decryption yield the original reply with 6 verification badges;
  - real reply-window expiry cancels the invoice (`Cancelled`), fails the payment (`InvoiceCancelled`) and pays
    the bond via keysend (`Success`);
  - reveal before commitment rejected; asker cancel returns the hold without a slash;
  - key withheld after settlement → claim bond → slash keysend `Success`;
  - proof console renders settled, ghost and slashed evidence; no console or page errors.

## How to reproduce

See [`OPERATIONS.md`](OPERATIONS.md) for the node/gateway topology and environment variables. With the two
FNN nodes and channel running:

```bash
cd /root/vouch
npm install
npm test
npm run build
npm run gateway        # separate terminal or background
npm run e2e
```

The end-to-end suite writes fresh evidence to `docs/evidence/live-proof-evidence.json`.
