# Operations

## Live topology

| Component | Location | Notes |
|---|---|---|
| Frontend | Vercel project `vouch` → https://vouch-fiber.vercel.app | Built with `VITE_API_URL` set to the gateway tunnel origin |
| Gateway | VPS port `8790` (`/root/vouch-data/start-gateway.sh`) | Serves `/api` and `dist/` |
| Public ingress | Cloudflare quick tunnel → `http://127.0.0.1:8790` | URL stored in `/root/vouch-data/tunnel-url.txt`; the gateway also serves the SPA, so the tunnel URL alone is a complete fallback |
| Payee FNN | `/root/fiber-test/node2` — RPC `:8237`, P2P `:8238` | Expert / invoice issuer node |
| Payer FNN | `/root/fiber-test/node1` — RPC `:8227`, P2P `:8228` | Asker / labelled testnet demo wallet node |
| Channel | `0x430f748e477bc5ce3f00d634ada15201007d37ebfdfd8ef942253543e6eef12f` | Public `ChannelReady` on Pudge testnet |

Runtime paths on the VPS (outside the repository):

- `/root/vouch-data/state.json` — persisted request/evidence state (mode `0600`)
- `/root/vouch-data/signing-key.json` — gateway ECDSA P-256 key (mode `0600`, created on first start)
- `/root/vouch-data/gateway.log`, `cloudflared.log`, `tunnel-url.txt`
- `/root/vouch-data/start-gateway.sh` — gateway launcher with environment variables
- `/root/vouch-data/README-OPS.md` — short quick-reference for this topology
- `/root/vouch/.env.production` — local-only frontend build variable (`VITE_API_URL`)

## Start and health checks

```bash
# 1. FNN nodes (if not running)
cd /root/fiber-test/node1 && nohup ./fnn -c config.yml -d >> node.log 2>&1 &
cd /root/fiber-test/node2 && nohup ./fnn -c config.yml -d >> node.log 2>&1 &

# 2. Gateway
nohup /root/vouch-data/start-gateway.sh > /root/vouch-data/gateway.log 2>&1 &

# 3. Tunnel
nohup /root/held-data/cloudflared tunnel --no-autoupdate --url http://127.0.0.1:8790 \
  > /root/vouch-data/cloudflared.log 2>&1 &
grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' /root/vouch-data/cloudflared.log | head -1 \
  > /root/vouch-data/tunnel-url.txt
```

Health checks:

```bash
curl -s http://127.0.0.1:8790/api/health | jq '{ok, network, fnnVersion, channel: .channel.payee.state}'
curl -s "$(cat /root/vouch-data/tunnel-url.txt)/api/proof" | jq '.counts'
curl -s -o /dev/null -w '%{http_code}\n' https://vouch-fiber.vercel.app/
```

The gateway reconnects the two FNN peers at boot and every 60 seconds if `list_peers` no longer shows the
counterparty.

## Changing the tunnel URL

Quick tunnels are ephemeral. If the tunnel restarts and the URL changes:

1. Update `/root/vouch-data/tunnel-url.txt`.
2. Update `/root/vouch/.env.production` with `VITE_API_URL=<new-url>` and rebuild/test:
   `cd /root/vouch && VITE_API_URL=<new-url> npm run build`.
3. Redeploy the Vercel frontend: `vercel --prod --yes` (then `vercel alias set <deployment> vouch-fiber.vercel.app`
   if the production alias is not automatic).
4. The gateway continues serving the same rebuilt `dist/` at the new tunnel origin.

## Backups and state recovery

- Back up `/root/vouch-data/state.json` and `/root/vouch-data/signing-key.json`. Rotating the signing key
  invalidates verification of older commitments; keep the key.
- Because FNN has no `list_invoices`, state must be restored before reconciling open holds. Holds still live on
  Fiber will be picked up on the next reconciliation by `payment_hash`.
- If state is lost while a hold is `Received` on the payee node, cancel it directly on the node to release the
  payer's capacity:

```bash
curl -s -X POST -H 'Content-Type: application/json' \
  -d '{"id":1,"jsonrpc":"2.0","method":"cancel_invoice","params":[{"payment_hash":"0x…"}]}' \
  http://127.0.0.1:8237
```

## Channel liquidity

- Snapshot in the proof console shows both nodes' `local_balance`, `remote_balance`, `offered_tlc_balance` and
  `received_tlc_balance`.
- The payer node needs outbound liquidity toward the payee to pay holds; the payee node needs outbound liquidity
  toward the payer to pay bond keysends. Keep a bond reserve on the payee node above the sum of active bonds.
- If the peers are disconnected, `send_payment` fails with `max outbound liquidity 0`. The gateway's
  `connect_peer` loop addresses this; manual reconnect:

```bash
curl -s -X POST -H 'Content-Type: application/json' \
  -d '{"id":1,"jsonrpc":"2.0","method":"connect_peer","params":[{"pubkey":"<peer pubkey>","address":"/ip4/127.0.0.1/tcp/8238"}]}' \
  http://127.0.0.1:8227
```

## Verification runs

- `cd /root/vouch && npm test` — unit tests.
- `npm run e2e` — full Chromium + live-Fiber suite against the running gateway. It creates requests on the
  seeded expert and creates two short-lived test experts (`ghost-test`, `claim-test`) for expiry and
  key-withheld coverage. Run it on a clean state file or expect additional proof entries.
- Evidence output: `docs/evidence/live-proof-evidence.json` (also served live at `/api/proof`).

## Logs

- Gateway: `/root/vouch-data/gateway.log` — startup, node info failures, reconciliation errors.
- FNN nodes: `/root/fiber-test/node1/node.log`, `/root/fiber-test/node2/node.log`.
- Tunnel: `/root/vouch-data/cloudflared.log`.
- Per-request RPC evidence is in `state.json` and visible at `/#/proof`.
