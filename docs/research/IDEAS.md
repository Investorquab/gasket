# Ideas: Build Gasless on Pharos, Developer Challenge

Event: Pharos Atlantic Testnet, 07/12/26 to 17/12/26, 1,500 PROS shared by the top five (500/400/300/200/100), plus a merge into `PharosNetwork/examples`. Scored on **practical engineering value, boundary verification and reproducibility**. Research and sources: `ideas-research.md` (read 2026-12-07).

## Entry strategy

- **One strong submission, in Track 1.** Track 2 already has a strong, complete entry (samigulec/pharos-sponsor-kit). Track 1 will get many small edits of the template, and that is exactly why a *library-grade* policy kit with an offline simulator stands out.
- Do the **warmup and register today**, because the A/B/C accounts arrive after registration and quotas are fixed (no resets).
- Bank all **three boundary cases**, including bonus C, with receipts, plus the Account B control.

---

## 1. Recommended: PolicyKit + SponsorSim (Track 1)

**One line:** a composable `willPay` policy library, plus an offline simulator that reproduces Pharos's sponsorship rules, so any developer can prove a policy safe before spending real, non-refundable quota.

**The problem, with evidence:**
- Quotas are fixed for the round with no top-ups (challenge page §3).
- `willPay` storage writes persist even when the target reverts, an app revert still burns quota, and the upfront reservation is `gasLimit × maxFeePerGas` while settlement is `gasUsed × effectiveGasPrice` (starter kit README, "Pinned Protocol Rules").
- So every policy bug costs real budget, and today the only way to test is on the live testnet.
- The organisers name the missing pieces themselves: vouchers in `payerData`, circuit breakers tied to `lockedBalance()`, and blocking direct `willPay` calls (comments in `QuotaGuardSponsorTemplate.sol`).

**What's in it:**
- **Policy modules**, each small, tested and composable through one `willPay`:
  - target and selector allowlist, `value == 0`;
  - per-call gas cap and max-fee cap (stops reservation inflation);
  - per-sender budget with **reserved buckets**, so one account draining can't touch another (directly the "B stays intact" boundary);
  - cooldown and rate limit;
  - **EIP-712 voucher in `payerData`**, bound to sender, nonce, target, selector, calldata hash, gas cap, fee cap and expiry, so Account C replaying A's voucher fails;
  - optional Merkle allowlist;
  - **caller restriction**, so self-paid direct `willPay` calls can't mutate quota (after spike S1);
  - **epoch circuit breaker** tied to `registry.lockedBalanceOf(this)`.
- **SponsorSim**: a Foundry test library that models the protocol as the starter describes it. It reserves at `willPay`, keeps writes on a target revert, settles `gasUsed`, and treats `willPay` reverting differently from returning false. Every boundary case becomes a unit test that costs no quota, and each module ships its tests.
- **Live proof**: one script runs boundary A (C spoofing A through `payerData`, A changing the target or selector, a non-zero value, a gas limit over the cap), boundary B (a revert burns quota and charges the payer; sponsored calls interleaved with direct `willPay` calls and rejections), bonus C (two concurrent requests on the 1-slot micro-pool, with block order rebuilt from receipts) and the Account B control. It writes receipts, balances and settlement logs into the fee-attribution write-up.

**Why it beats the obvious entries:**
- Most entries will be the template with a voucher. This is a **library plus a test harness** other developers reuse, which is what "practical engineering value" and a merge into `examples` reward.
- The simulator is something nobody in the field has. It also makes reviewers' reproduction cheap.

**Users:**
- **Pharos dApp teams**: copy the modules, compose a sponsor and run SponsorSim in CI.
- **Pharos DevRel**: merge it as the reference policy.
- **First 60 seconds:** `forge test` runs green offline, then `./verify --dry-run` prints the predicted boundary outcomes before anything is broadcast.
- **Judge path:** fresh-account reproduction is one command once their keys are in `.env`, and the dry run needs no keys at all.

**Depth ladder:**
- *Obvious:* the template plus a voucher.
- *Deeper:* the modular library with reserved buckets and caller restriction.
- *Deepest buildable:* plus SponsorSim, live A/B/C proofs and a Foundry plugin, so `forge test` checks any third-party policy against the boundary suite.

**Proof plan:**
- "C can't spend A's quota": a live `payerData` spoof is rejected, and A's and B's quotas are unchanged on-chain.
- "Gas inflation can't lock the budget": a gas limit over the cap is rejected.
- "A revert burns quota as documented": shown with numbers, and clearly labelled expected protocol behaviour, not a bug.
- "At most one of two concurrent requests wins": two receipts with their in-block order.
- The simulator's predictions are checked against live receipts; report the match rate.

**3-minute demo:** offline test suite → dry-run predictions → live run → receipts table showing B intact → concurrency result.

**Build plan (about 7 days):**
- **Day 1:** register, warmup with the kit, spikes S1 (who calls `willPay`) and S2 (can a self-deployed sponsor `lockFor` itself), read the rolling FAQ.
- **Days 2-3:** modules and SponsorSim.
- **Day 4:** deploy your own sponsor, fund it with `lockFor`, dry-run.
- **Day 5:** live boundary A, B and C plus the B control.
- **Day 6:** fee-attribution write-up, README, snapshots, `proof-pack`.
- **Day 7:** reproduce from a fresh clone with fresh accounts, then submit.

**User spikes** (needs your registered accounts):
- **S1:** deploy a probe sponsor that records `msg.sender` and `tx.origin` inside `willPay`, then send one `0x53` through it.
- **S2:** `lockFor` your own sponsor with faucet PHRS.

**Risks:**
- **S1 decides caller restriction.** If `msg.sender` is a system address, restrict to it. If it's the tx sender, use the `ctx.sender == msg.sender` pattern and document how a self-paid call behaves.
- **Crowding in Track 1.** The simulator and live A/B/C proofs are the moat.

**Score:** high on all three criteria. **Prize EV:** I'd estimate a top-3 chance of about 40–55% (the field is still forming).

---

## 2. Alternative: a viem/ethers "sponsored transaction" plugin + wagmi hook (Track 2)

**One line:** let any dApp send a `0x53` transaction with a library call such as `walletClient.sendSponsoredTransaction({ sponsor, to, data })`. It has typed errors and a **quota-free approval preflight**: call `willPay` with `eth_call` under a state override, so you know whether the sponsor would approve without spending anything.

**Why it's different from the existing Track 2 entry:** samigulec ships a CLI. This is a library apps import, and it comes with a hook for frontends, so it's adopted where developers already work.

**Journey:**
- A dApp developer runs `npm i` and adds one line, and gets a gasless send with readable rejections.
- Judge path: a test suite plus a tiny demo page.

**Risks:**
- It overlaps samigulec's preflight.
- Browser wallets can't sign `0x53` (assumption S4), so the hook needs a session-key signer, and that must be designed honestly.

**Score:** medium-high. **EV:** top 5 is likely; top 3 is harder because of the overlap.

## 3. Alternative, conditional on spike S3: an x402 gas-station agent (Track 3)

**One line:** an agent that starts with zero PHRS checks its activation, activates once, and then runs gasless through a voucher sponsor. When its quota runs out mid-session, it buys a fresh voucher batch over **x402 in USDC**, or falls back to paying itself, with clear states throughout.

**Why it fits:** Pharos markets "Agent Native", and `PharosNetwork/examples` already has an x402 skill for Atlantic. You've already shipped x402 in OneSeat. Track 3 has the fewest strong entries so far.

**Condition:** S3, a working USDC token and x402 facilitator on Atlantic. If that fails, fall back to the voucher path with self-pay only.

**Score:** medium-high if S3 passes. **EV:** a good top-5 chance; it's the most demo-able of the three.

---

## Rejected

- Template + voucher only: the starter suggests it, so it'll be the most common entry.
- CLI fee auditor: the starter's `inspect` and samigulec already do it.
- Pool monitor as a main entry: already built (samigulec).
- 4337 paymaster: not native `0x53`.
- Telegram depletion bot: the wrong form for an engineering jury.

## Open questions

- **S1:** what is `msg.sender` inside `willPay` during `0x53` validation?
- **S2:** can anyone `lockFor` a self-deployed sponsor?
- **S3:** which USDC and facilitator support x402 on Atlantic?
- **S4:** can any browser wallet sign type `0x53`?
- Are multiple submissions per person allowed? The rules don't say, so ask in Discord.
- What is PROS worth? I didn't check.
