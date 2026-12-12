# Gasket: status

**Update this file whenever you finish a step or stop.** The next agent starts here.

Last updated: 2026-12-12.

### 2026-12-12: Track 1 funding granted, sponsor is above the water level

The organiser approved the compliant sponsor and locked **45 PROS** for `0x7cc3…4817` (lock tx `0xf3093783…e248e`, block 34503325; details and on-chain check in `docs/research/RESEARCH.md`, 2026-12-12). Their stated floor at 2 gwei is 40 PROS, so we are 5 PROS above it. Condition: `maxFeePerGas <= 2 gwei` (SDK sends 1 gwei). `gasket status` confirms 45 locked, epoch 1, buckets 1/2 at 0.02 unspent.

**Preflight bug found and fixed (2026-12-12).** The gas step failed on every RPC (Alchemy too) with an empty revert. Cause: `eth_estimateGas` with a payer but no `gas` makes the node run `willPay` with the block gas limit, so the sponsor refuses (our 300k cap) and the node reports an empty revert. The organiser's ChallengeSponsor fails the same way without a gas limit and passes with one. Fix: preflight now sends `gas` at the payer's own cap (Gasket `config`/call rule, or `maxGasLimitPerTx`, else 200k) plus the real fee, and clamps the +20% buffer to that cap. New `packages/sdk/test/preflight.test.ts` (4 tests). `pnpm check`: 75 contract, 32 SDK, 33 CLI, 7 voucher-service.

Live results after the fix (free, read-only): `preflight --from $A` passes every step: estimate 167,867 gas with the payer, limit 201,441, funding **eligible** (the payer-included estimate only passes above the water level), "would be sponsored". `gasket verify` dry run: all 12 steps predicted as expected, in **sponsored 0x53 mode** (no longer the direct-call fallback). `.env` holds the developer's challenge wallets (A `0x99d6…78A7`, B `0x0509…b14a`, C `0x378F…4ee4`; B shows 0.01 remaining on ChallengeSponsor). An Alchemy Atlantic RPC is set in `PHAROS_RPC_URL`.

**Final live run done (2026-12-12, developer approved).** `pnpm gasket verify --broadcast --control` with the challenge wallets: **12/12 steps passed**, blocks 34519698 to 34520231, `steps.json` has no errors, every prediction matched. Proof pack committed at `evidence/run-2026-12-12T21-07-31-204Z/SUBMISSION_PROOF.md`.
- Boundaries on-chain as real 0x53: A1 `NO_BUCKET`, A2 `TARGET_NOT_ALLOWED`, A3a `GAS_LIMIT_TOO_HIGH`, A3b `VALUE_NOT_ALLOWED`, B2c `NO_BUCKET` (each included with status 0, sender paid, no `Sponsored`, no bucket moved; reason = preflight decision). A0 `WRONG_CALLER` has the `Refused` event on-chain (direct call). B1 approved-then-reverted charged A's bucket only; B2a/B2d record R7 strikes 1 and 2 as designed; B's bucket untouched throughout.
- **Official B control (CTL2):** `0x4d84e9a6…8405fc`, ChallengeSponsor -> `ReferenceApp.run(1)`, status 1, block 34520221, B paid 0 gas; B's `remainingBudgetWei` 0.01 -> 0.009946523; ChallengeSponsor's locked balance dropped exactly the fee.
- Our sponsor's locked balance 45 -> 44.999604885 PHRS. A now has 0.01235, C 0.00267 PHRS.
- `gasket evidence` fixed before committing the pack: it said "Official TargetedSponsor ... B's target unknown" (pre-Step-2 wording), had no ChallengeSponsor quota movement for the control, and did not say where refusal reasons come from. New sections "How the refusals are proven" and "Official B control"; new CLI test (34 CLI tests).
- The 2026-12-08 rehearsal pack (`evidence/run-2026-12-08T01-54-12-278Z`, throwaway wallets) stays uncommitted.

**Done 2026-12-12:** README links the proof pack, the control tx and a results table; RESEARCH records the 6th finding (estimate needs `gas` with a payer). Pushed through `db7de8d`.

**Later on 2026-12-12 (local commits, not pushed yet):**
- The process-notes file is no longer published (kept locally, ignored via `.git/info/exclude`); every link to it is removed. It remains in older git history.
- Funding verdict uses the organiser's stated floor inside the measured range (G = 20M): `status` now says ELIGIBLE for our 45 PROS. `verify` keeps sponsored mode inside the range. PHRS amounts print exactly. 33 SDK tests.
- Landing page Proof section: leads with the 12 of 12 live run (proof pack + B control links), 75 tests, and our own sponsor's reconciled fee (CTL1 `0x95752b6b…69b7cf`) as the reference tx. Checked in headless Chrome against the published version; same card pattern.

**Skipped by the developer (2026-12-12): a live VOUCHER-mode run.** A has 2 strikes (epoch 1, never bumped). Rerunning the suite would take A to 3 at B2a and refuse it `STRIKED_OUT`, so the run would fail midway. Strikes only reset after striking out plus `strikeCooldown` (3600) epochs. Workable path: owner sends `configure` with `accessMode: VOUCHER` and `maxStrikes: 5`, run `verify` (dry, then `--broadcast`, no `--control`), then `configure` back to OPEN / 3 (A then sits struck out on our sponsor until the owner moves the epoch). About 4 owner txs; deployer has 0.0495 PHRS. Voucher mode is already proven offline (boundary suite in both modes, SDK digest on anvil).

**Pushed 2026-12-12 through `9cb99ed`; the live landing page shows the new Proof section. The developer chose to skip the voucher-mode live run.**

**Evening 2026-12-12: reproducibility and a full doc pass (local commits, not pushed yet).**
- **Trial bucket (live, developer approved):** `configure --broadcast` added bucket 3 (0.05 PHRS) and made it the default (txs `0xa79bbbb7…c1b1`, `0x814b0659…3924`). Any account without its own bucket can now be sponsored. Free preflight from a brand-new wallet (nonce 0) and from C both pass every step. **A real send from a brand-new wallet (nonce 0, balance 0) was refused by the node: errcode 80004 INVALID_ACCOUNT_ADDRESS, nothing charged** (2026-12-12). Preflight now fails that case; docs tell reviewers to fund the wallet once first. Untested: whether a receive-only (funded, never sent) address is enough. Side effects, documented: anyone can use the bucket up (F-1, owner refills with `bump-epoch`, which rolls every bucket); `verify` now flags A1/B2c because C is no longer bucketless.
- **Code:** preflight shows the node's revert text instead of "RPC Request failed."; CLI help/comments no longer say TargetedSponsor or "period in seconds"; the proof lists each step's payer reconciliation (proof pack regenerated, same run). Tests: 75 contract, 35 SDK, 34 CLI, 7 voucher-service.
- **Docs:** REVIEWER (fastest path via the trial bucket, commands run live, current numbers), README (final-run sample, Try the live sponsor, Planned after the hackathon: live VOUCHER run and why, token note, layout), audit.md (live sponsor, F-1 for the trial bucket, run done), POLICY_GUIDE, FEE_ATTRIBUTION, SPONSORSIM (calibration from the live run), PRODUCT (marked as the original plan), new SDK and CLI READMEs. Landing page hero shows the real 12/12 run; FAQ entry for the trial bucket.

**Later 2026-12-12 (local, not pushed yet):**
- **Submodules:** `contracts/lib` is now two git submodules pinned to the exact commits the vendored copies matched file for file: OpenZeppelin v5.4.0 (`c64a1ed`) and forge-std `15b2df9` (v1.17.0 + 11 commits). GasketSponsor's executable bytecode is identical (metadata hash differs only by line endings). Fresh `git clone --recurse-submodules` builds and passes all 75 contract tests. README and REVIEWER give the clone step.
- **x402 honesty fix:** the gas station is built and offline-tested only; it has never run on Atlantic, needs a VOUCHER-mode sponsor (ours is OPEN), and the agent's address must exist on-chain (80004). Landing page, FAQ, README and its package README now say so; the live run is listed under "Planned after the hackathon".
- Not done from the merge-readiness list (by choice): splitting the challenge harness (verify/evidence, A/B/C, ChallengeSponsor) from the reusable core; removing project-internal files (STATUS, research, AGENTS.md, CLAUDE.md) from the public repo.

**Pushed** with the developer's yes (see git log). **Next:** the developer submits the form (https://forms.gle/MZh3wVj4VYKg8qb36) before Sat 2026-12-19 23:59 UTC+8.

Previous update: 2026-12-11. **Step 2 opened (see `docs/research/RESEARCH.md`, 2026-12-10): the challenge model changed.** The B control is now `ReferenceApp.run(1)` paid by the shared **ChallengeSponsor** (`0xfa21…431B`), not `sponsoredTarget(B)` on TargetedSponsor. A/B/C now carry quotas on ChallengeSponsor (A 0.02, B 0.01, C 0 PROS). Token is **PROS** (code still says PHRS in places, cosmetic). **Submissions close Sat 2026-12-19 23:59 UTC+8 (15:59 UTC); email requests (Track 1 funding, BYO wallets, allowlist) to `code@pharos.xyz` by Wed 2026-12-16 23:59 UTC+8.** A rehearsal sponsor is deployed on Atlantic from throwaway wallets (see "Live state"). The repo is public and pushed at https://github.com/Investorquab/gasket (through commit 062bd66); `evidence/` is not committed yet, and recent doc edits are uncommitted.

### Changed 2026-12-11 (this session): Atlantic sponsor-policy compliance (Track 1 funding)

The organiser reviewed `GasketSponsor.sol` for Track 1 vault funding and put it on **hold**: `willPay` broke three published Atlantic sponsor-policy rules. The rules were verified against the starter kit's `docs/SPONSOR_POLICY_NOTES.md` and `skills/pharos-sponsored-tx/SKILL.md` (both fetched and read; they say exactly what the review said). All three are fixed; `pnpm check` stays green (75 contract, 28 SDK, 32 CLI).

- **No clock reads in `willPay`.** Periods, rate windows, cooldowns, strike cool-off and voucher expiry use an owner-bumped `currentEpoch` (new `bumpEpoch` / `setEpoch`, `EpochSet` event; starts at 1 so a real approval's `lastSponsoredAt` is never the "never" 0). Config field names keep their `Seconds` suffix for ABI stability; the unit is now epochs. `Voucher.expiry` -> `expiryEpoch` (new VOUCHER_TYPEHASH; SDK digest re-proven byte-for-byte by the anvil tests).
- **No external calls in `willPay`.** Voucher and Merkle `payerData` decode inline (no `this.`); signatures use `ECDSA.tryRecover` (EOA only, ERC-1271 dropped); the `registry.lockedBalanceOf` floor moved out of `_evaluate` into `previewWillPay` (off the node's validation path). `LOW_BALANCE` is now a preflight-only signal; the node enforces its own water level.
- **No shared hot slot.** The R8 global cap is sharded across 8 per-sender buckets (`globalSpentShard` / `globalPeriodShard`, keyed by `sender % 8`, each allowing `cap/8`). `GasketRace.t.sol` proves the last-1-slot race within one shard; F-1's blast radius shrank to one shard (audit.md updated).
- **Registry gas cap -> 2 gwei** in `gasket.config.json` and the CLI default (their recommendation; ~45 PROS water level). State 2 gwei in the funding email.
- Docs updated: `README`, `docs/PRODUCT.md`, `docs/POLICY_GUIDE.md`, `audit.md`.
- **Compliance proof added:** `docs/POLICY_COMPLIANCE.md` maps each of the three policy rules to code and to the starter-kit rule text, and `test/security/GasketPolicy.t.sol` (2 tests) proves `willPay` approves even when every registry read reverts (no external call) and that wall-clock time never rolls a budget (no clock read). `forge lint src/` is clean (no block-timestamp finding). 75 contract tests now.
- **Epoch keeper added:** `gasket bump-epoch` and `gasket set-epoch <n>` commands (owner-only, dry run unless `--broadcast`), plus `docs/EPOCH_KEEPER.md` (how the epoch model works and how to run a cron/loop keeper). `status` now shows the current epoch. New parse test in `cli.test.ts` (33 CLI tests).
- **x402 gas station added:** `packages/voucher-service` lets a zero-PHRS agent pay a little USDC over x402 (EIP-3009) for an EOA-signed Gasket voucher, then send its own sponsored tx. Off-chain, never touches `willPay`; runs locally (no private-server dependency, which the reproducibility rubric requires). 7 offline tests (x402 verification + the handler). README, landing page (FAQ) and repo layout updated.
- **README + landing feature pass:** surfaced every feature so a judge sees it all from the README alone: a policy-compliance section, the `bump-epoch` / `set-epoch` tools, an x402 gas-station section, and an SDK `sendSponsored` integration snippet. **Corrected the stale live-sponsor address** in the README header from the superseded `0x56fd…bc63` to the redeployed `0x7cc3…4817` (+ counter `0xc749…971c`). Landing-page FAQ gained compliance and tooling entries.

**Done 2026-12-12:** the reply was sent and the organiser funded the vault (45 PROS, see the 2026-12-12 entry above). The old live sponsor `0x56fd…bc63` is superseded.

**Redeployed 2026-12-11 (compliant GasketSponsor is live).** After the developer topped up the deployer to 0.054 PHRS, `pnpm gasket deploy --broadcast` deployed:
- **GasketSponsor `0x7cc3fcc82c8ff8d12af274970d85a70a27864817`** (deploy tx `0x6527b3ef7c41bed58647e5ca16ca69ffe77484d1dcc0c9638e7e3da86914aff0`)
- GaslessCounter `0xc749c173a07104e4fc632fd8e71d6b104fa6971c` (tx `0x10ed8a9b…`)

Owner/deployer `0x9D7875eA30aBaC09Fb5Ca3d6a4fEcdBFa93E51c3`. Cap **2 gwei**, access OPEN, buckets 1/2 at 0.02 PHRS, voucher signer `0x15A021Bc118B5730598934546Fd1EBCC9cff1f01`, **current epoch 1**. A transient RPC error hit the config sync after the call rule landed; `pnpm gasket configure --broadcast` applied the remaining 6 changes (2 buckets, 2 assigns, ack target, signer), and `gasket configure` now reports in sync. **Locked 0 PHRS: below the water level (~21.6-100 PHRS at 2 gwei), awaiting the organiser's Track 1 vault funding after they approve the new address.** `gasket.config.json` and `contracts/deployments/688689.json` updated to the new addresses.

### Changed 2026-12-10 (this session)

- Recorded Step 2 in `docs/research/RESEARCH.md` (addresses, ABIs, funding by email, submission rules, deadlines).
- `verify` CTL2 now targets **ChallengeSponsor -> ReferenceApp.run(1)** (not `sponsoredTarget(B)`); the snapshot reads B's `remainingBudgetWei`. Added `ATLANTIC.challengeSponsor` / `.referenceApp`; config `control` default is `run(uint256)`. Verify tests updated (payer label `challenge`).
- `PaymentContext` field 6 renamed to the canonical `effectivePriorityFeePerGas` (positional, no behaviour change; SDK keeps its local key).
- REVIEWER.md and README point at the new control. `pnpm check` green (28 SDK + 32 CLI).
- Added the bonus **challenge:03** race boundary: `contracts/test/GasketRace.t.sol` proves the last-1-slot race on the global pool (exactly N winners, every loser refused `GLOBAL_CAP`, pool never overspent). 68 contract tests now.
- Recorded the organiser's challenge:03 clarification in `docs/research/RESEARCH.md` (2026-12-10, relayed by the developer): there is no shared public race-pool sponsor, challenge:03 is optional, and running it live needs our own shared-quota sponsor plus a Track 1 funding email.
- **Not done:** token label is still "PHRS" in code and some docs (cosmetic, same native token as PROS); the live run still needs the developer; the Track 1 funding email is not yet sent; **challenge:03 has no live step** (no shared race-pool sponsor exists, organiser confirmed 2026-12-10): the offline proof in `GasketRace.t.sol` is the evidence unless the developer deploys their own shared-quota sponsor.

## How to check everything still works

```bash
pnpm install          # once (pnpm 11; Node 22)
pnpm check            # forge build + forge test + SDK build + typecheck + TS tests
```

Expected: 75 contract tests, 28 SDK tests (5 run against anvil, skipped if anvil is missing), 32 CLI tests, all passing.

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
- **Live sponsor: `0x56fd969563db3baab5ea5820794f0421a931bc63`** (fixed contract: spec field order, registry gas cap 1 gwei), counter `0x9d781c837493d1eaebe7a2a363faa9cc8efc2dac`. Locked 0.065 PHRS: below the water level (about 11 to 50 PHRS), so it takes no 0x53 yet; direct `willPay` calls work.
- Old sponsors `0x26dd…734d` and `0x7843…ac43` are retired; their PHRS was withdrawn and moved to the live one.
- **Atlantic rehearsal passed** (`reports/run-2026-12-08T01-54-12-278Z`, proof pack written to `evidence/run-2026-12-08T01-54-12-278Z/`, **not committed**: it uses throwaway accounts; commit only the final run with the assigned ones, or keep this as a fallback if the developer decides so). Direct mode, 7/7 steps: A0 `WRONG_CALLER`, A1 `NO_BUCKET`, A2 `TARGET_NOT_ALLOWED`, A3a `GAS_LIMIT_TOO_HIGH`, A3b `VALUE_NOT_ALLOWED`, B2b approval charged A's bucket only, B2c `NO_BUCKET`; B's bucket untouched throughout.
- The first try of that run passed A1 on a rate-limit error; fixed (direct send errors are always RPC errors) and rerun. Lesson: always read `steps.json` for errors before trusting "All steps passed".
- Balances after: deployer about 0.004, A about 0.0124, C about 0.0028, B 0.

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
   - CTL2 is now fixed by Step 2: B's clean control is **`ReferenceApp.run(1)`** (`0x8C8b…0983`, `run(uint256)` pure, 0 reverts `ZeroInput()`, no event) paid by **ChallengeSponsor** (`0xfa21…431B`). No `sponsoredTarget` lookup. Evidence is the receipt plus `QuotaReserved` and B's `remainingBudgetWei` before/after. Addresses and ABI in RESEARCH.md (2026-12-10); confirm on-chain before broadcasting.
   - Then `pnpm gasket verify --broadcast`. Review `reports/run-*/`. If clean, run once more with `--broadcast --control` only if the official control is still missing (it spends B's fixed quota: one clean control is enough).
   - `pnpm gasket evidence`, read `evidence/run-*/SUBMISSION_PROOF.md`, commit it.
4. Check: the first deploy also confirms `evm_version = cancun` works on Atlantic (a failure here means switching to `paris` or `shanghai` in `contracts/foundry.toml`).
5. Check: deploy transactions are sent as viem defaults (EIP-1559). If Atlantic rejects them, send legacy (`gasPrice`).

### 2. Docs and submission

Done (2026-12-08): `README.md` (rewritten), `docs/POLICY_GUIDE.md`, `docs/REVIEWER.md`. Links checked, no em dashes, numbers from `private/evidence/pnpm-check-2026-12-08.txt`.

Still to do:
- README: add the final evidence links after the live run.

Done (2026-12-10, updated 2026-12-11): landing page live at https://gasket-demo.vercel.app, deployed to Vercel project `gasket` (static page in `site/`). Moved off GitHub Pages because `*.github.io` is blocked on some networks (the developer's ISP, and likely some judges) and loaded only over a VPN; Vercel's CDN is reachable without one.

Auto-deploy: the repo is git-connected to the Vercel project, and a root `vercel.json` serves `site/` as static output with no install or build step. So every push to `main` builds correctly from the repo root and redeploys, with no Root Directory project setting. Do not set a Root Directory in the Vercel dashboard: it would conflict with `vercel.json` (git would then build from `site/` and look for `site/site/`). An earlier attempt that connected git without this config shipped a 404 (the root build had no index.html); the `vercel.json` fixes that and a live push on 2026-12-11 proved the git build serves the page. Deploying by CLI still works: `vercel deploy --prod` from the repo root, or from `site/`. The `.vercel` link dir and `.env*` are git-ignored.

The GitHub Pages mirror (`.github/workflows/pages.yml`, https://investorquab.github.io/gasket/) is kept as a backup but is no longer the link given out. The Vercel URL is at the README top and set as the repo's website (About box). The page now shows the whole toolchain (a "What ships" section: x402 gas station, the CLI, the contract, SDK, SponsorSim, fee attribution, epoch keeper, policy compliance) and the deployed Atlantic addresses (sponsor, counter) linked to pharosscan; the Risks and Rules screens were tightened to cut empty space. The token is labelled PHRS on the page, matching the README (research notes keep the kit's own term PROS). The design kit assets under `site/assets/` are pruned to the ~450 KB the page loads.

Done (2026-12-10):
- `docs/FEE_ATTRIBUTION.md`: written. Method (reservation vs settlement, sender side `solveSenderGas`, payer side `reconcilePayer`, included refusals) plus a worked example from the real FaucetSponsor tx `0xbda4…e2fe` (committed fixture `packages/sdk/test/fixtures/atlantic-0x53.json`: settled 0.000083316 PHRS, reserved 0.00015). The live A/B/C per-tx table comes from the final evidence run.
- `audit.md`: internal audit done (attack-audit skill, one fresh-eyes subagent). 7 findings, none Critical/High. **Code changed:** F-2 `_setConfig` now rejects `maxStrikes>0 && strikeCooldown==0` (BadConfig); F-5 corrected the `cost` overflow comment. New suite `contracts/test/security/GasketAudit.t.sol` (5 tests) demonstrates F-1 (shared-pool griefing via direct `willPay`) and the F-2 fix. **73 contract tests green.** Linked from the README Security section. Full log + RoE in `private/audit/log.md`. F-1 is open-by-design (willPay is called as the sender, so a direct call cannot be told from a protocol call): mitigated by per-account buckets / VOUCHER mode and documented.
- Then the developer pushes to a public GitHub repo and submits the form (https://forms.gle/MZh3wVj4VYKg8qb36).

### 3. Optional if time

Voucher service (`packages/voucher-service`, with an x402 mode: Atlantic USDC `0xcfC8330f4BCAB529c625D12781b1C19466A9Fc8B` supports EIP-3009; the facilitator must be self-hosted), agent loop example, static status page, SponsorSim calibration against the live receipts.

## Research conclusions (2026-12-08)

Competitors (about 16 entries; scratch notes only): closest Track 1 rival is TriplePlayLabs/pharos-gasless (solid contract and CLI, live receipts via direct `willPay` calls that revert with a reason, water-level probes, per-block settlement reconciliation). No Track 1 entry has a self-sponsored 0x53 yet: everyone is below the water level. Gasket leads on rule depth (buckets, epoch windows, strikes, Merkle, call-bound EOA vouchers, sharded circuit breaker), reason codes without revert, SponsorSim, and config sync.

Plan items 1 to 4 are **done** (2026-12-08):
1. `verify` direct mode: below the water level, refusal probes are direct `willPay` calls whose receipts carry the `Refused` reason; new identity case A0 (C claims to be A, refused `WRONG_CALLER`). End to end on anvil: 7/7 steps pass with receipts.
2. Preflight `funding` step and `status` line: W = M x G x P with M read live, G as the measured range; a passing gas estimate proves eligibility; pending withdrawals flagged.
3. Fee-dependent simulations pass `gasPrice` (Atlantic's `eth_call` otherwise uses base fee 0).
4. Two-sided attribution: sender's other txs in the block are solved out; payer's locked balance reconciled against all sponsor-paid txs naming it (a real FaucetSponsor tx reconciles to the wei); included refusals flagged.

Next (needs the developer's yes, live transactions):
- Withdraw the old sponsor's 0.065 PHRS (`requestWithdraw` of the full balance, claim after the unlock block), redeploy the fixed contract, then run `gasket verify --broadcast` (auto direct mode) with the throwaway accounts as an Atlantic rehearsal. A pays its own gas for direct calls (about 0.0001 PHRS each); C has 0.003.
- With the assigned accounts: the same run, plus the official B control with `--control`: `ReferenceApp.run(1)` paid by ChallengeSponsor (known since Step 2, 2026-12-10).
Still open: 5. shared funding (`fund(bucketId)`).
Not worth it now: web dashboard, USD caps, ERC-4337 layers, a sponsor marketplace.

Facts learned: activation = the account exists in state (errcode 80004 before); a refused 0x53 can be included with status 0 and the sender pays; withdrawal is full-balance only, claimable after 256 blocks; reference app guess `0xd06db5794b87cb44e68ac9a17bcfba096badf32d` with `mint(uint256)` (unconfirmed, check against `sponsoredTarget(B)`). Sources are in the research agents' reports, summarised in RESEARCH.md where verified by us.

## Open questions

**Answered by Step 2 (2026-12-10, see `docs/research/RESEARCH.md`):**
- Reference app / B control: `ReferenceApp.run(1)` paid by ChallengeSponsor. No `sponsoredTarget` any more.
- Self-deployed sponsor funding: email `code@pharos.xyz` subject `Track 1 funding: <team>` by 2026-12-16 UTC+8; reviewed before funding.
- Sim + shared-sponsor evidence acceptable: yes. Two boundaries (at least one on-chain, via receipt or `remainingBudgetWei` at stated blocks), plus the B control.
- PaymentContext field 6: canonically `effectivePriorityFeePerGas` (not `contextFlags`, not `maxPriorityFeePerGas`); our order was right.
- Activation: an account with any prior transaction is activated. Detect by preflight.
- Water level: no exact formula published; round figures are ~200 PROS at 10 gwei, ~400 at 20 gwei (scales with the cap, as we measured).
- RPC: default public RPC 500 req/5 min, 64 pending/sender; use a free ZAN or Alchemy URL.

**Answered by the organiser (2026-12-10, see `docs/research/RESEARCH.md`):**
- **Race-pool sponsor for the optional `challenge:03`:** there is no shared public one; `racePoolSponsor` / `PHAROS_RACE_POOL_SPONSOR` is intentionally blank. challenge:03 is optional and not required for judging. Our offline proof (`GasketRace.t.sol`) is the evidence. To run it live we would deploy our own shared-quota sponsor and email `code@pharos.xyz` for Track 1 funding. (The old "micro-pool bonus C" framing is gone.)

**Still open:**
- **Registry withdrawal:** exact semantics of `withdraw(uint256)` and `claim()` (inferred from bytecode selectors).
- Multiple submissions per person?

## Known limitations

- R7 (revert strikes) needs a target that uses `GasketAware`. The ack is best-effort (`try`/`catch`), so if it runs out of gas the call still succeeds but the account gets a strike it did not earn; keep targets' gas headroom normal.
- A sender calling `willPay` directly uses only their own bucket and can only strike themselves (tested). Expected behaviour, not a bug.
- SponsorSim fees are lower than live fees (no intrinsic or calldata gas; see `docs/SPONSORSIM.md`).
- The SDK sends 0x53 with `maxPriorityFeePerGas = 0` and `maxFeePerGas` = the latest base fee (1 gwei), as real Atlantic 0x53 txs do. `eth_gasPrice` (10 gwei) is not used: it is above what is charged.
- The node enforces two registry rules before `willPay` decides anything: the payer's gas price cap (`maxGasPriceOf`, now set by `GasketSponsor`) and a minimum locked balance ("water level", exact value unknown, between 0.015 and 0.05 PHRS). Preflight checks the first; the second shows up as a gas estimate failure naming `TX_SPONSOR_BELOW_WATER_LEVEL`.
