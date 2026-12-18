# Contributing

## Development setup

Requirements: Node.js 22+, npm, and (for end-to-end tests) two connected FNN v0.10.1 nodes on CKB Pudge testnet
with an open channel, as described in `docs/OPERATIONS.md`.

```bash
npm install
npm test          # unit tests
npm run build
npm run gateway   # serves the app and API on :8790
npm run e2e       # browser + live-Fiber checks
```

For UI work run `npm run dev` (Vite proxies `/api` to `:8790`).

## Guidelines

- Keep protocol code and browser cryptography small, explicit and reviewable; avoid adding runtime
  dependencies to the gateway or frontend without a strong reason.
- Never send `R` before reveal, `K` before release, or reply plaintext to the gateway. Any change touching
  these paths must add or update tests in `tests/` and `scripts/e2e.mjs`.
- Keep the testnet disclosures in `docs/TESTNET-STATUS.md` and the UI accurate when behaviour changes.
- Do not commit state files, signing keys, `.env.production`, or tunnel URLs.
- Use clear commit messages describing the change and the reason.

## Pull request checklist

- [ ] `npm test` passes
- [ ] `npm run build` succeeds
- [ ] `npm run e2e` passes against a local gateway/nodes (or explain why it was not run)
- [ ] No secrets or private state committed
- [ ] Docs updated when behaviour, API or configuration changes
