# Gasket: status

**Update this file whenever you finish a step or stop.** The next agent starts here.

Last updated: 2026-12-08, end of build session 2. Challenge window 2026-12-07 to 2026-12-17; submissions close on challenge day 8 (around 2026-12-14, confirm on the form). A rehearsal sponsor is deployed on Atlantic from throwaway wallets (see "Live state"). Nothing has been pushed (no remote exists yet).

## How to check everything still works

```bash
pnpm install          # once (pnpm 11; Node 22)
pnpm check            # forge build + forge test + SDK build + typecheck + TS tests
```

Expected: 64 contract tests, 28 SDK tests (5 run against anvil, skipped if anvil is missing), 32 CLI tests, all passing.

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
| `gasket verify [--broadcast] [--control]`: the boundary runner (A1-A3b, B1, B2a-d, CTL1, CTL2) | `packages/cli/src/verify.ts` | 10 unit tests; dry run against the real contracts on anvil (deployed with `gasket deploy --broadcast`): every prediction matches its reason code in OPEN and VOUCHER mode |
| `gasket configure [--broadcast]`: syncs caps, call rules, buckets and members, ack targets, signer and access mode from `gasket.config.json`; revokes removed entries using the applied record in `contracts/deployments/`; `deploy` uses the same path | `packages/cli/src/sync.ts` | 8 planner tests; end to end on anvil (deploy, edit, sync, no-op rerun); live sponsor's record written with no changes needed |
| `gasket evidence [run-*]`: secret scan, then `evidence/run-*/` with `SUBMISSION_PROOF.md` | `packages/cli/src/evidence.ts` | 7 unit tests; scan of all 463 tracked files is clean; refuses a planted key |

## Live state (2026-12-08, rehearsal with throwaway wallets)

- `.env` holds five throwaway wallets generated locally (keys never printed). Addresses: `pnpm gasket check-account $A` etc.
- Live sponsor: `0x78435715f38a2f07b01b0301937857fabfb3ac43` (fixed contract, registry gas cap 20 gwei), counter in `gasket.config.json`. Cap 1 gwei. Locked: 0.065 PHRS, **far below the water level**: the node needs about 11 to 50 PHRS locked at a 1 gwei cap (RESEARCH.md, 'water level scales'). `gasket verify` (dry run) flags this on every step. **This is the blocker for any live run on our own sponsor.**
- Old sponsor `0x26ddabe9e80629fbdfae554b2d20cc9fdb5c734d` (registry cap 0, unusable): its 0.05 PHRS was withdrawn and moved to the new sponsor.
- Options: (a) get 11 to 50 PHRS (ask the organisers; faucet amounts are small), (b) ask in the FAQ for the exact water level and whether challenge sponsors get a lower one, (c) prove boundary A/B on the organisers' TargetedSponsor with the assigned accounts, and use our sponsor's evidence from SponsorSim and the preflight reads.
- Two rehearsal runs failed safely, sent nothing that was sponsored, and moved no bucket: run 1 (fee priced at `eth_gasPrice`, plus the zero registry cap), run 2 (zero registry cap). Each found a real gap, now fixed and tested. Raw runs in `reports/` (git-ignored).
- The throwaway accounts cannot send the official CTL2 control (`sponsoredTarget` is zero for them); that needs the organisers' assigned accounts.

**The live sponsor `0x7843…ac43` uses the old (wrong) PaymentContext field order and must be redeployed before any live run** (it cannot sponsor anyway until it holds the water level). Redeploy with `gasket deploy --broadcast`, then fund it to the water level. Withdrawing its 0.065 PHRS: `requestWithdraw` takes the full balance, then claim after the unlock block.

## How `verify` works (built in session 2)

- Plan: A1 (C sends A's call with A's voucher), A2 (unlisted target: the sponsor's `paused()`), A3a (gas cap + 1), A3b (1 wei value), B1 (`increment(0)`: approved revert), B2a-d (A sponsored, A direct `willPay`, C refused, A sponsored), CTL1 (B clean on our sponsor), CTL2 (B on the official TargetedSponsor, only with `--control`, always last).
- Dry run (no flags): predicts every step with preflight, exit 1 if any prediction differs. Free.
- `--broadcast`: sends A and C probes (forced where a refusal is the point), reads A/B/C remaining budget before and after each step, classifies the outcome (`rejected-by-node`, `sponsored-success`, `sponsored-revert`, `sender-paid`), runs checks (B untouched, A untouched on refusals, no `Sponsored` event on refusals, sender bucket charged on approvals, sender paid its gas on the direct `willPay`). Writes `reports/run-*/` (git-ignored).
- B is never forced, sends only when preflight agrees, and the run stops before B if any earlier step failed.
- Expected strikes: B1's revert gives A strike 1 at B2a; B2b's direct `willPay` (no target call, so no ack) gives strike 2 at B2d. Both are still approved (`maxStrikes` 3). This is R7 working, not a bug.
- Gas the accounts spend themselves: B2b (direct `willPay`) is a normal tx paid by A, and A3b sends 1 wei. A needs a little PHRS (the assigned diagnostic balance should do). If the node includes refused 0x53 txs and charges the sender, C pays for A1 and B2c too.
- `gasket evidence` then writes the committed copy. Commit only the reviewed final run.

## Next, in order

### 1. Deploy and run live (needs the developer)


1. Developer fills `.env` (copy `packages/cli`'s `gasket init` output or the root `.env.example`): `DEPLOYER_PRIVATE_KEY` (funded with a little PHRS), `PRIVATE_KEY_A/B/C`, `VOUCHER_SIGNER_PRIVATE_KEY`, optionally `PHAROS_RPC_URL` (ZAN or Alchemy).
2. `pnpm gasket deploy` (dry run), then `--broadcast`. `pnpm gasket fund 0.05 --broadcast`.
3. `pnpm gasket preflight --from $A` should PASS. `pnpm gasket verify` (dry run) must show no `<- differs` except possibly CTL2.
   - CTL2 needs the reference app's function: `sponsoredTarget(B)` gives the target, and `control.signature` in `gasket.config.json` must name a function in its code (the default `increment(uint256)` is an **assumption**; verify refuses to send B if the selector is not in the bytecode). No TargetedSponsor logs existed in the 60,000 blocks before 2026-12-07 23:50, so there was no live example to copy. Ask in the FAQ or read B's target code once B is assigned.
   - Then `pnpm gasket verify --broadcast`. Review `reports/run-*/`. If clean, run once more with `--broadcast --control` only if the official control is still missing (it spends B's fixed quota: one clean control is enough).
   - `pnpm gasket evidence`, read `evidence/run-*/SUBMISSION_PROOF.md`, commit it.
4. Check: the first deploy also confirms `evm_version = cancun` works on Atlantic (a failure here means switching to `paris` or `shanghai` in `contracts/foundry.toml`).
5. Check: deploy transactions are sent as viem defaults (EIP-1559). If Atlantic rejects them, send legacy (`gasPrice`).

### 2. Docs and submission

README (fill the live addresses and evidence links), `docs/FEE_ATTRIBUTION.md` (the write-up the challenge asks for, from the evidence run), `docs/POLICY_GUIDE.md` (how to configure each rule), `docs/REVIEWER.md` (reproduce with fresh accounts), `audit.md`, `AI_USAGE.md`. Then the developer pushes to a public GitHub repo and submits the form.

### 3. Optional if time

Voucher service (`packages/voucher-service`, with an x402 mode: Atlantic USDC `0xcfC8330f4BCAB529c625D12781b1C19466A9Fc8B` supports EIP-3009; the facilitator must be self-hosted), agent loop example, static status page, SponsorSim calibration against the live receipts.

## Research conclusions (2026-12-08)

Competitors (about 16 entries; scratch notes only): closest Track 1 rival is TriplePlayLabs/pharos-gasless (solid contract and CLI, live receipts via direct `willPay` calls that revert with a reason, water-level probes, per-block settlement reconciliation). No Track 1 entry has a self-sponsored 0x53 yet: everyone is below the water level. Gasket leads on rule depth (buckets, windows, strikes, Merkle, call-bound vouchers, EIP-1271), reason codes without revert, SponsorSim, and config sync.

Plan items 1 to 4 are **done** (2026-12-08):
1. `verify` direct mode: below the water level, refusal probes are direct `willPay` calls whose receipts carry the `Refused` reason; new identity case A0 (C claims to be A, refused `WRONG_CALLER`). End to end on anvil: 7/7 steps pass with receipts.
2. Preflight `funding` step and `status` line: W = M x G x P with M read live, G as the measured range; a passing gas estimate proves eligibility; pending withdrawals flagged.
3. Fee-dependent simulations pass `gasPrice` (Atlantic's `eth_call` otherwise uses base fee 0).
4. Two-sided attribution: sender's other txs in the block are solved out; payer's locked balance reconciled against all sponsor-paid txs naming it (a real FaucetSponsor tx reconciles to the wei); included refusals flagged.

Next (needs the developer's yes, live transactions):
- Withdraw the old sponsor's 0.065 PHRS (`requestWithdraw` of the full balance, claim after the unlock block), redeploy the fixed contract, then run `gasket verify --broadcast` (auto direct mode) with the throwaway accounts as an Atlantic rehearsal. A pays its own gas for direct calls (about 0.0001 PHRS each); C has 0.003.
- With the assigned accounts: the same run, plus the official B control with `--control` once `sponsoredTarget(B)` and its function are known.
Still open: 5. shared funding (`fund(bucketId)`).
Not worth it now: web dashboard, USD caps, ERC-4337 layers, a sponsor marketplace.

Facts learned: activation = the account exists in state (errcode 80004 before); a refused 0x53 can be included with status 0 and the sender pays; withdrawal is full-balance only, claimable after 256 blocks; reference app guess `0xd06db5794b87cb44e68ac9a17bcfba096badf32d` with `mint(uint256)` (unconfirmed, check against `sponsoredTarget(B)`). Sources are in the research agents' reports, summarised in RESEARCH.md where verified by us.

## Open questions (ask in the challenge FAQ / Discord, record answers here)

- **Asked 2026-12-08 (developer posted it):** the water level formula, PHRS for self-deployed sponsors, whether TargetedSponsor evidence is acceptable instead, and the reference app function.

- **Activation:** a confirmed sponsored tx came from a nonce-0 address, so "activated = nonce > 0" may be wrong. How is activation checked?
- **Version:** Atlantic runs v19 since 2026-12-02; the campaign baseline is v18.0. Any sponsorship behaviour change?
- **Refused requests:** rejected by the node, or included and charged to the sender? Are `willPay` writes kept on refusal? (Gasket is correct either way.)
- **Gas cap inside `willPay`** during validation? Keep `willPay` lean until known.
- **Micro-pool** for bonus C: address and access. (`verify` has no bonus C step yet; add it once the address is known.)
- **Water level:** the exact minimum locked balance for a sponsor (errcode 164), and whether it depends on the gas price cap.
- **Reference app ABI** for the B control: which function on `sponsoredTarget(B)` takes the positive integer?
- **Registry withdrawal:** exact semantics of `withdraw(uint256)` and `claim()` (inferred from bytecode selectors).
- Multiple submissions per person?

## Known limitations

- R7 (revert strikes) needs a target that uses `GasketAware`. The ack is best-effort (`try`/`catch`), so if it runs out of gas the call still succeeds but the account gets a strike it did not earn; keep targets' gas headroom normal.
- A sender calling `willPay` directly uses only their own bucket and can only strike themselves (tested). Expected behaviour, not a bug.
- SponsorSim fees are lower than live fees (no intrinsic or calldata gas; see `docs/SPONSORSIM.md`).
- The SDK sends 0x53 with `maxPriorityFeePerGas = 0` and `maxFeePerGas` = the latest base fee (1 gwei), as real Atlantic 0x53 txs do. `eth_gasPrice` (10 gwei) is not used: it is above what is charged.
- The node enforces two registry rules before `willPay` decides anything: the payer's gas price cap (`maxGasPriceOf`, now set by `GasketSponsor`) and a minimum locked balance ("water level", exact value unknown, between 0.015 and 0.05 PHRS). Preflight checks the first; the second shows up as a gas estimate failure naming `TX_SPONSOR_BELOW_WATER_LEVEL`.
