# @gasket/cli

`gasket`: deploy, configure, fund, inspect and prove a Gasket sponsor on Pharos Atlantic. Run it from the repo root as `pnpm gasket <command>`.

Part of [Gasket](../../README.md). Landing page: https://gasket-demo.vercel.app

## Setup

Keys come only from a local `.env` at the repo root (git-ignored). They are never taken on the command line and never printed.

| Variable | Used for |
| --- | --- |
| `DEPLOYER_PRIVATE_KEY` | deploys and owns the sponsor; sends `configure`, `fund`, `bump-epoch` |
| `PRIVATE_KEY_A`, `PRIVATE_KEY_B`, `PRIVATE_KEY_C` | the challenge roles, written as `'$A'`, `'$B'`, `'$C'` in commands |
| `VOUCHER_SIGNER_PRIVATE_KEY` | signs vouchers (VOUCHER mode) |
| `PHAROS_RPC_URL` | optional; a dedicated RPC (the public one allows about 500 requests per 5 minutes) |

The sponsor's rules live in `gasket.config.json` at the repo root.

## Commands

Every command that sends a transaction is a dry run unless you add `--broadcast`.

| Command | What it does |
| --- | --- |
| `init` | writes `gasket.config.json` and `.env.example` |
| `deploy [--broadcast]` | deploys `GasketSponsor` (and the example `GaslessCounter`), then applies the config |
| `configure [--broadcast]` | makes the live sponsor match `gasket.config.json`: caps, call rules, buckets and members, the default bucket, ack targets, voucher signer, access mode. Shows the plan first and sends only what differs |
| `fund <PHRS> [--broadcast]` | locks PHRS for the sponsor in the SponsorRegistry |
| `bump-epoch`, `set-epoch <n>` | move the sponsor's epoch, which rolls budgets, rate windows, cooldowns and strike cool-off (owner only) |
| `status [--json]` | caps, buckets, locked balance, epoch and the water-level verdict |
| `check-account <addr\|'$A'>` | one account's bucket, remaining budget and strikes |
| `preflight [args] [--from '$A'] [--to <addr>] [--sig "f(uint256)"] [--voucher] [--payer <addr>]` | free checks before signing; ends with `would be sponsored` or the reason it would not |
| `send [same flags] [--broadcast] [--force]` | preflight, sign a `0x53` locally, broadcast, attribute the fee. `--force` is refused for `'$B'` |
| `voucher issue [args] [--for '$A'] [--to ...] [--sig ...]` | sign a voucher bound to one call |
| `attribute <txHash> [--json]` | who paid one transaction, with the payer's locked balance reconciled |
| `verify [--broadcast] [--control] [--direct\|--sponsored]` | the boundary runner: predicts every step for free, and with `--broadcast` sends them and checks each outcome. `--control` adds the official B control on ChallengeSponsor, always last |
| `evidence [run-<id>] [--force]` | secret-scans a reviewed run and writes `evidence/run-*/SUBMISSION_PROOF.md` |

Examples, from the repo root:

```bash
pnpm gasket preflight --from '$A'
```

```bash
pnpm gasket preflight 0 --from '$A'
```

```bash
pnpm gasket verify
```

See the main [README](../../README.md#the-tools) for the boundary runner's cases and [`docs/REVIEWER.md`](../../docs/REVIEWER.md) to reproduce a run with fresh accounts.

Tests: `pnpm --filter @gasket/cli test` (34 tests).
