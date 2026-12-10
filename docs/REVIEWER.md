# Reproducing the boundary run with fresh accounts

This guide takes a reviewer from a clean checkout to an on-chain boundary run on Pharos Atlantic with accounts of their own. Nothing in it depends on the author's accounts, servers or keys.

## What you need

- Node 22, pnpm 11, Foundry 1.10.
- Five new Atlantic accounts: a deployer, A, B, C and a voucher signer. Any EVM key works; for example `cast wallet new` prints a fresh address and key. Keep the keys in your own `.env` only.
- Testnet PHRS, depending on the run you want:

| Run | Deployer | A | C | Sponsor locked |
| --- | --- | --- | --- | --- |
| **Direct mode** (refusals proven by direct `willPay` calls) | about 0.01 (deploy and setup at 1 gwei) | about 0.005 | about 0.003 | a little, for example 0.01 |
| **Full mode** (real `0x53` transactions) | about 0.01 plus the lock | none | none | at least the water level, about 11 to 50 PHRS at a 1 gwei cap |

Why the two modes: the Pharos node refuses every `0x53` for a sponsor whose locked balance is below its water level (`TX_SPONSOR_BELOW_WATER_LEVEL`), and that level is far above faucet amounts. A direct `willPay` call is an ordinary transaction, so it works at any funding level and still records the sponsor's decision and reason on-chain. `gasket verify` picks the mode for you and says which one it picked.

## 1. Build and test

```bash
pnpm install
```

```bash
pnpm check
```

Expected: 64 contract tests, 28 SDK tests and 32 CLI tests pass (five SDK tests need anvil and are skipped without it).

## 2. Keys

```bash
pnpm gasket init
```

This writes `gasket.config.json` (the policy, with defaults that work on Atlantic) and `.env.example`. Copy `.env.example` to `.env` and fill in `DEPLOYER_PRIVATE_KEY`, `PRIVATE_KEY_A`, `PRIVATE_KEY_B`, `PRIVATE_KEY_C` and `VOUCHER_SIGNER_PRIVATE_KEY`. Leave `PHAROS_RPC_URL` empty to use the public RPC, or set a dedicated one. The CLI never takes keys on the command line and never prints them.

## 3. Deploy and fund

```bash
pnpm gasket deploy
```

```bash
pnpm gasket deploy --broadcast
```

The first command is a dry run. The second deploys `GasketSponsor` and the example target `GaslessCounter`, then applies the config: the call rule for `increment(uint256)`, a bucket for A and one for B (C gets none), the ack target and the voucher signer. The sponsor's constructor also sets its gas price cap in the SponsorRegistry. The addresses are saved to `gasket.config.json` and `contracts/deployments/688689.json`.

```bash
pnpm gasket fund 0.01 --broadcast
```

```bash
pnpm gasket status
```

`status` shows the caps, the buckets and the funding verdict (`below-water-level`, `unknown` or `eligible`).

```bash
pnpm gasket check-account '$A'
```

`check-account` shows an account's address, bucket, remaining budget and strikes.

## 4. Predict, then run

```bash
pnpm gasket verify
```

The dry run prints every step, what it expects, and what a free preflight predicts. Every line should match, except `CTL2` (the official control), which needs a B account assigned by the organisers.

```bash
pnpm gasket verify --broadcast
```

Each step prints its transaction link, its outcome, who paid, and its checks. The raw run is written to `reports/run-<time>/` (`snapshot-before.json`, `steps.json`, `snapshot-after.json`).

What each check proves:

| Check | Meaning |
| --- | --- |
| `outcome` | the transaction ended as expected (refused, sponsored, sponsored-revert, or paid by the sender) |
| `reason on chain` | the receipt's `Refused` event carries the expected reason code (direct mode) |
| `no approval` | no `Sponsored` event on a refusal |
| `A untouched`, `B untouched` | the bucket's remaining budget, read before and after the step, did not move |
| `sender bucket charged` | an approval was charged to the sender's own bucket |
| `sender paid its gas` | for a direct call, the sender's balance fell by exactly the fee |

**Read `steps.json` before trusting "All steps passed".** Every step should have a `txHash` and no `error`. An RPC error (rate limit, nonce, funds) is classified as `rpc-error` and fails the step, but a quick look costs nothing.

## 5. Proof pack

```bash
pnpm gasket evidence
```

This scans the run and every tracked file for the key values in your `.env` and for key assignments, refuses to write if it finds one, and otherwise writes `evidence/run-<time>/SUBMISSION_PROOF.md`: accounts and quotas before and after, and one row per step with its transaction link, outcome, payer, fee and the A and B bucket movement.

## 6. Check any fee yourself

```bash
pnpm gasket attribute <txHash>
```

For one transaction: its type, payer field, receipt, fee, the sender's balance change with its other transactions in the block removed, and the payer's locked balance before and after the block reconciled against every sponsor-paid `0x53` naming it. On a real FaucetSponsor transaction the reconciliation matches to the wei.

## The official Account B control

The required control (`CTL2`) is B's clean success transaction. Since Step 2 (2026-12-10) it runs on the shared **ChallengeSponsor** `0xfa219F1493D5ee63cEbC266327E40F0A299D431B`, which pays B's call to the fixed **ReferenceApp** `0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983`: `run(1)` (`run(uint256)`, a positive integer succeeds, 0 reverts `ZeroInput()`). B needs a quota on ChallengeSponsor (0.01 PROS, assigned by the organisers). The default `"control": { "signature": "run(uint256)", "args": ["1"] }` in `gasket.config.json` already matches; `verify` checks the function exists in the app's code before B may send, and B never sends anything preflight predicts will fail. Evidence is B's receipt plus its `remainingBudgetWei` on ChallengeSponsor before and after.

```bash
pnpm gasket verify --broadcast --control
```

The control is always the last step, and the run stops before B if any earlier step failed.
