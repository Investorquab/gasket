# Internal security audit

This is an **internal** audit of Gasket, performed by the build team, not an independent third party. It
attacked the repository and the contracts locally: the `GasketSponsor` policy contract, its types and example
target, and the SDK and CLI that build and sign transactions. No live Atlantic transaction was sent and the
deployed rehearsal sponsor was not attacked (the project rule: no live transaction without the developer's explicit approval). Confirmed findings were fixed where a clean fix
exists, and the fixes were re-run; findings that are inherent to the Pharos model are documented with the
reasoning and deployment guidance. Failures are kept in the table below.

| | |
| --- | --- |
| Date | 2026-12-10 (updated 2026-12-11 for the policy refactor and 2026-12-12 for the live run and the trial bucket) |
| Commit audited | the commit that adds this file (base `062bd66`); fixes in the same change set |
| Contracts | `GasketSponsor.sol`, `GasketTypes.sol`, `GasketAware.sol`, `examples/GaslessCounter.sol`. Live sponsor on Atlantic `0x7cc3fcc82c8ff8d12af274970d85a70a27864817` (policy-compliant redeploy, 2026-12-11; not attacked). The earlier rehearsal sponsor `0x56fd…bc63` is retired |
| Toolchain | Foundry 1.10, solc 0.8.24 (evm cancun), Node 22, pnpm 11 |
| Tests | 75 contract tests (incl. 4 invariants, the 5 `test/security/GasketAudit.t.sol` and the 2 `test/security/GasketPolicy.t.sol`), 35 SDK, 34 CLI, 7 voucher-service; all green (2026-12-12) |
| Method | secret sweep (tree + 49 commits of history); recon read (identity, money, external trust); one in-session fresh-eyes subagent; every reported item re-verified against the code; forge PoCs for confirmed behaviours |

## Summary

| Area | Checks | Result | Notes |
| --- | --- | --- | --- |
| Secrets | regex scan of tree + full history; key handling; logging | Clean | 8 hits, all false positives (OZ P256 constants, deliberate test keys) |
| Identity / ownership | WRONG_CALLER, onlyOwner / onlyBucketManager, two-step transfer | Safe | one account can never touch another's private bucket |
| Vouchers (R5) | replay, forgery, signer swap, binding | Safe + F-4 | single-use nonce, EIP-712 binds chain + contract; **EOA-only signer, no external calls**; value not bound (Info) |
| Budget / accounting (R3/R8) | overflow, truncation, period rollover, shared pools | F-1, F-5 | no overspend; shared pools griefable by direct calls, now bounded to one of 8 shards |
| Strikes (R7) | cooldown logic, ack scope, non-ack targets | F-2, F-3, F-6 | one config footgun fixed; two documented limits |
| Funds | fund / withdraw / claim reentrancy and theft | Safe | onlyOwner, no per-user balances |
| SDK / CLI | 0x53 signing, voucher building, key loading | Safe | keys from env only, never logged; signing verified against real txs |

**7 findings: 1 Medium, 3 Low, 3 Info. None Critical or High. No fund theft, no cross-account budget theft, no
voucher replay.** The two cleanly fixable issues (F-2, F-5) are fixed and re-verified. The worst realistic
impact is F-1: a member of a **shared** sponsor budget can deny that shared budget to the other members for a
period, at the cost of their own gas and gaining nothing. Since the 2026-12-11 policy refactor (note below) the
global cap is sharded, so a direct-call griefer now affects only its own 1-of-8 shard, not the whole sponsor;
F-1 does not apply to A's and B's per-account buckets. Since 2026-12-12 the live sponsor also has a **shared
trial bucket** (bucket 3, 0.05 PHRS, the default for any account without its own bucket) so reviewers can try it
with fresh wallets. That bucket is F-1's case by choice: anyone can use it up for the current epoch, at their own
gas cost, and the owner refills it with `gasket bump-epoch`. A's and B's buckets are unaffected.

### 2026-12-11 update: Atlantic sponsor-policy refactor

To qualify for Track 1 vault funding, `willPay` was made compliant with the published Atlantic sponsor policy
(starter kit `docs/SPONSOR_POLICY_NOTES.md` and `skills/pharos-sponsored-tx/SKILL.md`): it now reads no block
clock (periods, windows, cooldowns and voucher expiry use an owner-bumped `currentEpoch`), makes no external
calls (vouchers decode inline and verify with `ECDSA.tryRecover`, EOA only; the registry locked-balance check
moved to `previewWillPay`), and writes no shared hot slot (the R8 global cap is sharded across 8 per-sender
buckets). All 75 contract tests and the SDK/CLI suites stay green (see `docs/POLICY_COMPLIANCE.md`). Line references elsewhere in this audit
predate the refactor; the findings and fixes are unchanged except F-1's blast radius, now bounded to one shard.

## Threat model

**Promises Gasket makes** (from the README and the rules):
1. One account can never spend another account's budget.
2. The sponsor pays only for calls it allowlisted, within its gas, fee, value, rate and budget rules.
3. A refused request is free to the sponsor and writes no state.
4. A voucher is single-use and bound to one call; a stolen or replayed voucher is useless.
5. Only the owner can change the policy; ownership moves in two steps.
6. Account B's reserved quota stays intact through the whole run.

**Attackers considered:** an anonymous sender building any `PaymentContext`; a funded user with their own
bucket; a co-member of a shared bucket; a malicious contract set as voucher signer or ack target (owner-trusted,
so a "what if this is compromised" case); a front-runner racing a shard of the global pool; a reviewer reading the public
repo.

**Trust boundaries:** sender ↔ sponsor (`willPay`, called as the sender), sponsor ↔ SponsorRegistry, target ↔
sponsor (`ack`), owner ↔ user, user ↔ user (shared buckets, global cap).

## Checks by area, with evidence

**Identity and ownership.** `willPay` refuses `WRONG_CALLER` unless `msg.sender == ctx.sender`
(the first check in `willPay`), and `_commit` only ever writes `accounts[ctx.sender]`, so a caller can only affect
their own account. Admin setters are `onlyOwner` / `onlyBucketManager`; ownership is two-step
(`transferOwnership` → `acceptOwnership`, non-zero enforced). Evidence: existing rule tests (A0 `WRONG_CALLER`),
and `invariant_strangerNeverSponsored`, `invariant_accountB_budgetUntouched` (4096 fuzzed calls).

**Vouchers (R5).** The nonce is single-use, keyed by the `voucherSigner`. The EIP-712 digest binds `chainId` and
`verifyingContract`, so a voucher does not replay across chains or sponsors. Signatures are verified with
`ECDSA.tryRecover` (EOA only): since the 2026-12-11 refactor `willPay` makes no external calls, so there is no
ERC-1271 staticcall and no contract-signer reentrancy surface at all. Evidence: the SDK anvil test (voucher
digest equals the contract's) and the per-rule voucher tests.

**Budget and accounting (R3/R8).** `cost = gasLimit * maxFeePerGas` is uint256; the bucket check
`spent + cost > budgetPerPeriod` runs on full uint256 and `budgetPerPeriod` is uint128, so any `cost ≥ 2^128`
is refused before the `uint128` casts in `_commit`, which are therefore exact (F-5 corrects a misleading
comment). No overspend: `invariant_bucketNeverOverspent`, `invariant_sponsorPaysOnlyApprovedCalls`. Shared
accounting is advanceable by direct calls: F-1.

**Strikes (R7).** The cooldown-zero footgun is F-2 (fixed). The ack scope is F-6; non-ack targets are F-3.
Evidence: `test/security/GasketAudit.t.sol` and the existing R7 rule tests.

**Funds.** `fund` is permissionless top-up; `requestWithdraw` / `claimWithdraw` are `onlyOwner`; `claimWithdraw`
sends to an owner-chosen address; the contract holds no per-user balances. No unprivileged path. F-7 notes that
third-party donations are not refundable.

**SDK / CLI.** Keys are read only from environment variables (`packages/cli/src/context.ts`) and never put on the command
line or logged; `.env*`, `*.key`, `*.pem`, `keys.json` are git-ignored. The 0x53 signer keeps the key inside the
account object and is verified against two real Atlantic transactions (`test/fixtures/atlantic-0x53.json`). The
`gasket evidence` scanner refuses a planted key and ignores known public dev keys.

## Findings

| ID | Severity | What was wrong and its impact | How exploited (one line) | Fix / status | Re-verified |
| --- | --- | --- | --- | --- | --- |
| F-1 | Medium | A direct `willPay` call commits shared accounting (global cap, a shared bucket) with no real sponsorship. A member of a shared budget can deny it to the others for the period. Not applicable to per-account buckets (self-harm only). Attacker gains nothing and pays their own gas. | Call `willPay` directly from an allowlisted/funded EOA until `globalSpent` or the shared bucket hits its cap; others then get `GLOBAL_CAP` / `BUCKET_EMPTY`. `test_F1_directWillPay_advancesGlobalCap_withoutSponsoring` | **Open by design** - infeasible to patch (willPay is called *as the sender*, so a protocol call and a direct call are indistinguishable). Documented; deployment guidance: use per-account buckets or VOUCHER mode (each direct call burns a single-use nonce). Live since 2026-12-12: the shared trial bucket accepts this risk on purpose, capped at 0.05 PHRS per epoch. | 3 `test_F1_*` tests pin the behaviour and the safe private-bucket case |
| F-2 | Low | `maxStrikes > 0` with `strikeCooldown == 0` made the `STRIKED_OUT` gate unreachable, so R7 was silently off. Owner config footgun. | Enable strikes, leave cooldown 0; reverting sponsored calls never cool an account off. | **Fixed:** `_setConfig` now reverts `BadConfig` for that combination. | `test_F2_setConfig_rejectsStrikesWithoutCooldown`, `..._acceptsStrikesWithCooldown` |
| F-3 | Low | R7 only strikes targets listed as ack targets (`a.pending = ackTargets[c.to]`). A reverting call to an allowed but non-ack target still costs the sponsor its reservation and earns no strike. Bounded by R3/R4. | Repeatedly send reverting calldata to an allowed non-ack target. | **Documented** limitation (README Limitations, "R7 needs cooperating targets"). Use `GasketAware` ack targets for allowlisted selectors. | Covered by the R7 rule tests and the documented bound |
| F-4 | Info | The voucher binds sender/target/selector/dataHash/gas/fee/expiry/nonce but not the call `value`; `dataHash == 0` is a selector-wide wildcard. "Bound to the exact call" is slightly oversold. | A voucher plus a rule with `allowValue = true` authorises any value for that selector. | **Documented.** `value` is separately gated by R1 `allowValue` (default false), so exposure needs an explicit owner opt-in. Binding value would change the typehash (not done). | Behaviour is by design; noted |
| F-5 | Info | The comment at the `cost` computation claimed the product "cannot overflow uint128"; the reasoning was wrong though the outcome is safe. | n/a (comment only) | **Fixed:** comment corrected to the real reason (the budget check refuses `cost ≥ 2^128`). | Full suite green |
| F-6 | Low | Any listed ack target can clear any account's `pending` via `ack(account)`, defeating R7 for arbitrary accounts. | A buggy or compromised ack target calls `ack` for unrelated accounts. | **Documented.** Behind the owner-only `setAckTarget` allowlist; only ack targets you trust. | Behaviour is by design; noted |
| F-7 | Info | `fund()` is permissionless, but only the owner can withdraw, so a third-party top-up is unrecoverable by the funder. | A non-owner calls `fund()`; the funds lock to the sponsor. | **Documented** for users. | n/a |

## What was not tested, and residual risk

- **No live attack.** Nothing was run against the deployed Atlantic sponsor or the SponsorRegistry; the registry
  withdrawal semantics are inferred from bytecode selectors (see `docs/research/RESEARCH.md`) and are trusted.
  The on-chain check is the live boundary run with the assigned accounts on 2026-12-12: 12 of 12 steps passed
  ([`evidence/run-2026-12-12T21-07-31-204Z/SUBMISSION_PROOF.md`](evidence/run-2026-12-12T21-07-31-204Z/SUBMISSION_PROOF.md)).
- **F-1 is inherent.** Any sponsor that keeps budget state in `willPay` shares this property on Pharos. Gasket
  limits it with per-account buckets and the VOUCHER nonce; a shared pool among untrusting parties remains a
  trusted-group primitive.
- **Owner trust.** The owner, bucket manager, voucher signer and ack targets are trusted roles. A compromised
  owner can drain or repoint the sponsor; F-6 is one instance. Two-step ownership and the role split limit blast
  radius but do not remove owner trust.
- **SponsorSim ≠ Atlantic.** The offline simulator omits intrinsic and calldata gas and uses `maxFeePerGas` as
  the effective price (see `docs/SPONSORSIM.md`); it proves rule logic, not exact live gas.
- **No formal verification or external audit.** This is an internal review only.
