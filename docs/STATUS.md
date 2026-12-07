# Gasket: status

**Update this file whenever you finish a step or stop.** The next agent starts here.

Last updated: 2026-12-07, end of build session 1. Challenge window 2026-12-07 to 2026-12-17; submissions close on challenge day 8 (around 2026-12-14, confirm on the form). Nothing has been deployed or sent on-chain yet. Nothing has been pushed (no remote exists yet).

## How to check everything still works

```bash
pnpm install          # once (pnpm 11; Node 22)
pnpm check            # forge build + forge test + SDK build + typecheck + TS tests
```

Expected: 60 contract tests, 13 SDK tests (4 run against anvil, skipped if anvil is missing), 3 CLI tests, all passing.

## Done

| Step | Where | Evidence |
| --- | --- | --- |
| Research, protocol checks on Atlantic | `docs/research/` | RESEARCH.md "Day-1 spike results" |
| Specification | `docs/PRODUCT.md` | |
| `GasketSponsor`: rules R1-R9, `previewWillPay`, reason codes, funding | `contracts/src/GasketSponsor.sol` | 40 rule tests |
| `GasketAware` (best-effort ack) + `GaslessCounter` example | `contracts/src/` | regression test `test_R7_unlistedTarget_stillWorks` |
| SponsorSim + MockSponsorRegistry + reusable `SponsorBoundarySuite` | `contracts/test/sim/`, `docs/SPONSORSIM.md` | 18 boundary tests (open + voucher mode) |
| Invariant tests (B untouched, C never sponsored, sponsor pays only approved, no overspend) | `contracts/test/GasketInvariant.t.sol` | 4 invariants |
| pnpm workspace, `pnpm check` | root `package.json` | |
| SDK: 0x53 encode/sign/decode/recover | `packages/sdk/src/tx0x53.ts` | rebuilds 2 real Atlantic 0x53 txs byte for byte (fixtures) |
| SDK: preflight, attribute, sendSponsored, vouchers, reason codes | `packages/sdk/src/` | anvil test: voucher digest equals the contract's; preflight reports the contract's reason; reasons match the Solidity enum |
| CLI: init, deploy, fund, status, check-account, preflight, send, voucher, attribute | `packages/cli/src/` | `gasket attribute` verified live on a real Atlantic 0x53 |

## Next, in order

### 1. `gasket verify` (the boundary runner): the most important missing piece

Add `verify [--broadcast]` to `packages/cli/src/commands.ts`. Default is a dry run that prints each step's predicted outcome (use `preflight`). With `--broadcast` it sends, waits, attributes, and writes evidence. Use **our own deployed Gasket sponsor** for the probes (the rules allow "a self-deployed sponsor with equivalent test roles"), so the shared pool and the fixed A/B quotas are not spent on failures.

Steps, each recorded as `{case, account, expected, txHash?, outcome, attribution, bucketBefore, bucketAfter}`:

1. **Snapshot**: for A, B, C: balance, nonce, bucket, remaining budget; sponsor locked balance; TargetedSponsor `sponsoredTarget(B)` and B's balance.
2. **A1**: C sends A's voucher-carrying call (`--voucher` issued for A, sent by C): expect refusal, A's and B's remaining unchanged.
3. **A2**: A calls a target not on the allowlist (e.g. the sponsor address itself or a fresh contract): expect refusal.
4. **A3**: A with `gasLimit = maxGasLimit + 1`: expect refusal. Then A with `value = 1 wei`: expect refusal.
5. **B1**: A calls `increment(0)`: expect approval, target revert, the sponsor pays (attribution `paidBy: sponsor`, `status: reverted`), A's bucket drops. Label it "expected protocol behaviour".
6. **B2**: interleave A sponsored `increment(1)`, A direct self-paid `willPay` (a normal tx calling `willPay` with A's context: A pays its own gas, the sponsor pays nothing), C refused, A sponsored again. Reconcile each fee to its payer from receipts and sender balances; show B's remaining unchanged.
7. **Control**: B sends one clean sponsored `increment(1)` on our sponsor, then the **required** control on the official TargetedSponsor `0x78e4F60a08118F57b63f063bAC296cC38a4adA66` (target = `sponsoredTarget(B)`; positive integer argument; see the reference app). Send the official control **last**.
8. **Bonus C** (optional): the organisers' micro-pool (address and access still unknown; see open questions). Send two signed 0x53 txs from two authorised accounts back to back without waiting, then rebuild the order from `transactionIndex` in the receipts; expect at most one approved.

How refusals show on-chain is not fully known: a refused 0x53 may be rejected by the node (`eth_sendRawTransaction` error) or included with a charge to the sender. Record whichever happens: the error text, or the receipt and the sender's balance change. Both count as "blocked without consuming A's or B's quota" if the buckets did not move.

### 2. `gasket evidence`

Write `evidence/run-<timestamp>/`: `snapshot-before.json`, `steps.json`, `snapshot-after.json`, and `SUBMISSION_PROOF.md` (a table: case, account, tx link, outcome, who paid, bucket before and after). Scan the repo for secrets first (regex for 64-hex-char keys and `PRIVATE_KEY=0x...` with a value) and refuse to write if found. Commit only the reviewed evidence of the final run.

### 3. Deploy and run live (needs the developer)

1. Developer fills `.env` (copy `packages/cli`'s `gasket init` output or the root `.env.example`): `DEPLOYER_PRIVATE_KEY` (funded with a little PHRS), `PRIVATE_KEY_A/B/C`, `VOUCHER_SIGNER_PRIVATE_KEY`, optionally `PHAROS_RPC_URL` (ZAN or Alchemy).
2. `pnpm gasket deploy` (dry run), then `--broadcast`. `pnpm gasket fund 0.05 --broadcast`.
3. `pnpm gasket preflight --from $A` should PASS; `pnpm gasket verify`, then `--broadcast`.
4. Check: the first deploy also confirms `evm_version = cancun` works on Atlantic (a failure here means switching to `paris` or `shanghai` in `contracts/foundry.toml`).
5. Check: deploy transactions are sent as viem defaults (EIP-1559). If Atlantic rejects them, send legacy (`gasPrice`).

### 4. Docs and submission

README (fill the live addresses and evidence links), `docs/FEE_ATTRIBUTION.md` (the write-up the challenge asks for, from the evidence run), `docs/POLICY_GUIDE.md` (how to configure each rule), `docs/REVIEWER.md` (reproduce with fresh accounts), `audit.md`, `AI_USAGE.md`. Then the developer pushes to a public GitHub repo and submits the form.

### 5. Optional if time

Voucher service (`packages/voucher-service`, with an x402 mode: Atlantic USDC `0xcfC8330f4BCAB529c625D12781b1C19466A9Fc8B` supports EIP-3009; the facilitator must be self-hosted), agent loop example, static status page, SponsorSim calibration against the live receipts.

## Open questions (ask in the challenge FAQ / Discord, record answers here)

- **Activation:** a confirmed sponsored tx came from a nonce-0 address, so "activated = nonce > 0" may be wrong. How is activation checked?
- **Version:** Atlantic runs v19 since 2026-12-02; the campaign baseline is v18.0. Any sponsorship behaviour change?
- **Refused requests:** rejected by the node, or included and charged to the sender? Are `willPay` writes kept on refusal? (Gasket is correct either way.)
- **Gas cap inside `willPay`** during validation? Keep `willPay` lean until known.
- **Micro-pool** for bonus C: address and access.
- **Registry withdrawal:** exact semantics of `withdraw(uint256)` and `claim()` (inferred from bytecode selectors).
- Multiple submissions per person?

## Known limitations

- R7 (revert strikes) needs a target that uses `GasketAware`. The ack is best-effort (`try`/`catch`), so if it runs out of gas the call still succeeds but the account gets a strike it did not earn; keep targets' gas headroom normal.
- A sender calling `willPay` directly uses only their own bucket and can only strike themselves (tested). Expected behaviour, not a bug.
- SponsorSim fees are lower than live fees (no intrinsic or calldata gas; see `docs/SPONSORSIM.md`).
- The SDK sends 0x53 with `maxPriorityFeePerGas = 0` and `maxFeePerGas = eth_gasPrice` (matches observed Atlantic txs).
