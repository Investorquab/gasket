# Gasket: leak-proof gas sponsorship for Pharos

**One line:** Gasket is a kit for paying your users' gas on Pharos without leaking your budget. It has composable `willPay` rules, a simulator that tests them offline before they cost real quota, and one command that proves them live on Atlantic.

**Track:** 1, Custom willPay Policy Contract (with tooling that also serves Tracks 2 and 3).
**Why the name:** a gasket seals a joint so nothing leaks. Gasket seals a sponsor so gas only flows to calls it meant to pay for.

Status: the original specification, written 2026-12-07 before the build. Facts about the protocol come from the starter kit and from read-only checks on Atlantic ([`research/RESEARCH.md`](research/RESEARCH.md), "Day-1 spike results").

> **This is the plan, kept for the record.** For what was actually built and how to use it, read the [README](../README.md), [`POLICY_GUIDE.md`](POLICY_GUIDE.md) and [`REVIEWER.md`](REVIEWER.md). The main differences from this plan:
>
> - **The B control** runs on the organisers' ChallengeSponsor (`ReferenceApp.run(1)`), not on TargetedSponsor: the challenge changed in Step 2 (2026-12-10).
> - **Time is counted in epochs**, bumped by the owner or a keeper, not in seconds: Atlantic's sponsor policy forbids clock reads in `willPay` (2026-12-11). For the same reason vouchers are EOA-signed only and the global cap is sharded.
> - **Boundary C (the shared last slot)** was not run live: the organisers confirmed there is no shared race-pool sponsor and that it is optional. It is proven offline in `contracts/test/GasketRace.t.sol`.
> - **`verify` does not deploy or write evidence itself:** `gasket deploy`, `gasket verify --broadcast` and `gasket evidence` are separate steps.
> - **Not built:** the agent loop example and the status page. The x402 voucher service was built (`packages/voucher-service`).
> - **The final live run** passed 12 of 12 steps on 2026-12-12: [`SUBMISSION_PROOF.md`](../evidence/run-2026-12-12T21-07-31-204Z/SUBMISSION_PROOF.md).

---

## 1. The problem, in plain words

A Pharos app can pay its users' gas. The app's **sponsor contract** decides, in a function called `willPay`, whether to pay for each transaction. Three facts make this easy to get wrong:

1. **Approval is charged even if the call then fails.** `willPay` runs before the user's call. If it says yes and the call reverts, the sponsor still pays and the quota still goes down.
2. **The sponsor reserves the worst case up front.** `willPay` sees `gasLimit × maxFeePerGas`, not what the call will really use. A user who sets a huge gas limit can lock up budget.
3. **Testing costs real budget.** Quotas in the challenge are fixed with no top-ups, and on any live network a policy bug is paid for in real gas.

Today a developer copies a template, edits it, and finds out on the live network what it lets through. Gasket replaces that with rules that are already tested, and a way to test new ones for free.

## 2. What we confirmed (so the design rests on facts)

| Fact | Evidence |
| --- | --- |
| `willPay` is called **as the sender** (`msg.sender == ctx.sender`) | the official FaucetSponsor approves only from the sender (eth_call from 5 callers) |
| So a direct, self-paid call to `willPay` by the sender reaches the same code, and can only affect **that sender's own** quota | follows from the above; tested in Gasket's suite |
| Anyone can fund a sponsor: `SponsorRegistry.lockFor(sponsor)` is permissionless | eth_call simulation |
| Approval can be predicted for free with `eth_call` of `willPay` from the sender; `eth_estimateGas` cannot do it | live test |
| `willPay` costs about 5.3k extra gas, which gas sizing must include | live estimate with and without `payer` |
| State written in `willPay` **persists even if the call reverts** | starter kit, "Pinned Protocol Rules" |
| One `0x53` transaction carries one call | starter encoder (14-field envelope) |

## 3. Who uses Gasket

| User | What they want | How Gasket serves them |
| --- | --- | --- |
| **Sponsor owner** (a dApp team, a game, an agent platform) | pay users' gas, never get drained | a policy built from tested rules, deployed from one config file |
| **End user or agent** | send transactions without holding PHRS | gasless sends, clear messages when sponsorship is refused, a fallback |
| **Voucher issuer** (the app's backend) | decide per request who gets sponsored | a small signing service and an EIP-712 voucher format the policy checks |
| **Policy author** (any Pharos dev writing their own rules) | know a policy is safe before deploying | SponsorSim and the boundary suite in Foundry, offline |
| **Reviewer or auditor** (challenge reviewers, Pharos DevRel) | reproduce every claim | one command, fresh accounts, an evidence pack |

## 4. Features

### 4.1 The policy contract: `GasketSponsor`

One sponsor contract that runs a **pipeline of rules**. Each rule is a small, separately tested module; the owner switches rules on and sets their limits. The first rule that says no stops the request, and the reason is emitted as a code.

| # | Rule | What it stops | Boundary it proves |
| --- | --- | --- | --- |
| R1 | **Call allowlist**: allowed `(target, selector)` pairs; `value` must be 0 unless allowed; one call per transaction | A switching target or function; sending value | A |
| R2 | **Gas and fee caps**: max `gasLimit` per call and max `maxFeePerGas` (per rule or per selector) | locking budget with inflated gas | A |
| R3 | **Per-account budget buckets**: each account (or group) has its own budget that resets each period; one account's use can never reach another's bucket | A draining B | B ("B stays intact") |
| R4 | **Rate limit and cooldown**: at most N sponsored calls per window, minimum gap between calls | burst draining | B |
| R5 | **Signed vouchers in `payerData`** (EIP-712): bound to sender, sponsor, chain, target, selector, calldata hash, gas cap, fee cap, expiry epoch and a one-time nonce; signer is an **EOA** (`willPay` makes no external calls, so no ERC-1271); vouchers can be revoked | C claiming A's identity; replaying or editing a voucher | A |
| R6 | **Merkle allowlist** (optional): sponsor only addresses in a published list | strangers | A |
| R7 | **Revert strikes** (new): the policy marks each sponsored call "pending"; a Gasket-aware target clears the mark when the call succeeds. Because writes in `willPay` survive a revert, an uncleared mark on the sender's next request proves the last sponsored call reverted. After N strikes the account is paused for a cool-off. No off-chain trust. | draining by deliberately reverting calls, which the protocol still charges | B |
| R8 | **Global circuit breaker**: a per-period cap on total sponsored spend, sharded across 8 per-sender buckets so it is never a single hot storage slot; the locked-balance floor is enforced by the node and surfaced in preflight, not inside `willPay` | a pool running dry; one bad day | B |
| R9 | **Owner controls**: pause, two-step ownership, separate roles for the voucher signer and the bucket manager, events for every change | operator mistakes | n/a |

Also part of the contract:

- **`previewWillPay(ctx)`**, a view that returns `(approved, reasonCode, reserved)` without writing anything.
- **Reason codes** shared by the contract, SDK and CLI (for example `TARGET_NOT_ALLOWED`, `GAS_LIMIT_TOO_HIGH`, `BUCKET_EMPTY`, `VOUCHER_INVALID`, `STRIKED_OUT`, `GLOBAL_CAP`).
- **`GasketAware` modifier** for target contracts: one line (`sponsorAck`) that clears the pending mark on success. Targets that don't use it simply run without R7.
- **Funding helpers:** `fund()` via `registry.lockFor(this)`, `requestWithdraw` / `claimWithdraw`.

**Documented behaviour, not bugs:** a revert after approval still costs quota, and a sender calling `willPay` directly can only use their own bucket. Both are shown in tests and in the write-up, labelled "expected protocol behaviour", as the challenge asks.

### 4.2 SponsorSim: the offline simulator (Foundry)

A Solidity test library that copies how Pharos runs a sponsored transaction:

1. calls `willPay` **as the sender** (confirmed fact);
2. reserves `gasLimit × maxFeePerGas`;
3. runs the target call;
4. **keeps the policy's state if the call reverts**;
5. settles `gasUsed × gasPrice` from the sponsor's locked balance.

It lets a policy author test every case for free:

- **`SponsorBoundarySuite`**: an abstract test contract. A policy author inherits it, points it at their policy, and gets the boundary tests for free: identity spoof through `payerData`, target swap, selector swap, non-zero value, gas over the cap, revert burn, direct `willPay` calls interleaved with sponsored ones, B's bucket untouched, two requests racing for the last slot.
- **Invariant tests** (fuzzing): "no sequence of A's and C's actions changes B's remaining budget", "total approved ≤ global cap", "a used voucher never approves twice".
- **Calibration:** after the live run, the simulator's predictions are compared with the real receipts, and the match rate is published.

### 4.3 The `gasket` CLI (TypeScript)

| Command | What it does |
| --- | --- |
| `gasket init` | creates `gasket.config.json` (rules, limits, buckets, voucher signer) and `.env.example` |
| `gasket deploy` | deploys `GasketSponsor` from the config and prints the address and settings |
| `gasket fund <amount>` | locks PHRS for the sponsor in the registry |
| `gasket status` | locked balance, period, global spend, each bucket's remaining, strikes, breaker state |
| `gasket check-account <addr>` | bucket, remaining budget and strikes |
| `gasket preflight [args] [flags]` | four checks before signing: the target simulates without reverting; `willPay` approves (eth_call from the sender, costs nothing); gas sized including the `willPay` overhead; the upfront reservation fits the bucket. Prints the reason code if refused. |
| `gasket send [args] [flags]` | preflight, sign a `0x53` locally (key from `.env`, never printed), broadcast, wait, attribute the fee |
| `gasket voucher issue` | signs an EIP-712 voucher (for testing; production uses the service in 4.4) |
| `gasket verify [--broadcast] [--control]` | runs boundaries A and B plus the Account B controls (`--control` adds the official one); the default is a dry run that prints predicted outcomes |
| `gasket attribute <txHash>` | who paid: tx type, `gasUsed × effectiveGasPrice`, sender balance change, sponsor events, bucket before and after |
| `gasket evidence` | writes `evidence/` (snapshots, receipts, attribution tables, explorer links), scans for leaked keys, writes `SUBMISSION_PROOF.md` |

### 4.4 Voucher service (small, optional)

A tiny HTTP service an app runs to decide who gets sponsored:

- **`POST /voucher {sender, to, data}`** returns a signed voucher. The service applies the app's own rules first (signed-in user, captcha, per-user limits) and logs every voucher it issues.
- **x402 mode (optional):** the voucher costs a small USDC payment over x402, so strangers pay their own way. Atlantic USDC supports the needed authorization; the facilitator is self-hosted. This turns a sponsor into a gas station that can't be drained for free.

### 4.5 SDK (`@gasket/sdk`)

The same logic as the CLI, as a library:

- `preflight`, `sendSponsored`, `attribute`, `getStatus`;
- typed errors carrying the reason codes;
- a viem-friendly signer interface.

Apps and agents import it. The CLI is a thin layer on top.

### 4.6 Example app and agent (proof that the kit is usable)

- **Gasless counter:** the reference "positive integer" app, made Gasket-aware, so R7 can be shown.
- **Agent loop:** an agent with no PHRS checks activation, gets a voucher, preflights, sends gasless, and handles quota running out mid-session by pausing until the next period or falling back to self-pay. Every state is printed.
- **Read-only status page** (static HTML): shows a sponsor's live state from the public RPC, for judges who don't want to run anything.

## 5. Flows

### 5.1 Sponsor owner: from zero to a protected sponsor

1. Clone the repo, `pnpm install`, then `pnpm gasket init`.
2. Edit `gasket.config.json`: allowed calls, gas and fee caps, buckets per account or group, rate limits, voucher signer, breaker floor.
3. `forge test`: SponsorSim runs the boundary suite and invariants against this config, offline and free.
4. `gasket deploy`, then `gasket fund <PHRS>`. Real `0x53` needs the sponsor above its water level, about 40 PHRS at a 2 gwei cap.
5. Optional: add `sponsorAck` to the target contract to enable revert strikes.
6. Give users access: assign buckets, publish a Merkle list, or run the voucher service.
7. Watch it: `gasket status`, or the status page.

### 5.2 End user or agent: a gasless transaction

1. **Check:** is this address ready (activated, has a bucket or a voucher)? `gasket check-account`.
2. **Get permission:** request a voucher from the app (if the sponsor uses R5).
3. **Preflight:** simulate the call and `willPay` for free. If it would be refused, stop here with a clear reason and spend nothing.
4. **Sign and send** a `0x53` transaction with the sponsor as payer. The user's address stays `msg.sender`.
5. **Confirm:** read the receipt; show who paid and the bucket left.
6. **If refused or out of quota:** show the reason code in plain words, then offer the fallback: wait for the next period, ask for a voucher, or pay your own gas.

### 5.3 Voucher issuer

1. The app's backend receives `{sender, to, data}` from a signed-in user.
2. It applies its own rules (rate limits, the user's plan, an x402 payment).
3. It signs an EIP-712 voucher bound to that exact call, with a short expiry epoch, and returns it.
4. The user's transaction carries the voucher in `payerData`, and R5 checks it on-chain.

### 5.4 Reviewer: reproduce everything

1. `git clone`, `pnpm install`, `pnpm check`: the suite is green offline, with no keys needed.
2. `gasket verify`: a dry run prints what will happen in each boundary case.
3. Put fresh A, B and C keys in `.env` (never on the command line).
4. `gasket verify --broadcast`: deploys a fresh Gasket sponsor (own quota, so the shared pool isn't used), runs boundary A, B and C, sends the Account B control, and writes `evidence/`.
5. Compare `evidence/` with the committed run: same outcomes, new hashes.

### 5.5 How the challenge accounts are used (fixed quotas, no waste)

- **Most probes run against our own Gasket sponsor,** which the rules allow ("a self-deployed sponsor with equivalent test roles"). We fund it ourselves, so failed probes don't burn the shared pool.
- **Account A:** the attacker. Target swap, selector swap, gas over the cap, revert burn.
- **Account C:** the stranger. Spoofs A's identity through `payerData`, replays a voucher.
- **Account B:** sends only clean transactions. One on our sponsor, and the required control on the official TargetedSponsor, sent last, after every other test, to prove B's quota is untouched.
- **Bonus C:** the dedicated micro-pool. Two concurrent requests for the last slot; block order is rebuilt from receipts and at most one is approved.

## 6. The boundary proof, case by case

| Case | Attempt | Expected | Evidence |
| --- | --- | --- | --- |
| A1 | C puts A's voucher or identity in `payerData` | refused (`VOUCHER_INVALID` / `WRONG_CALLER` / `NO_BUCKET`); A's and B's buckets unchanged | receipt or rejection, bucket reads before and after |
| A2 | A changes the target or selector | refused (`TARGET_NOT_ALLOWED`) | same |
| A3 | A sends a non-zero value / a gas limit over the cap | refused (`VALUE_NOT_ALLOWED` / `GAS_LIMIT_TOO_HIGH`) | same |
| B1 | A's sponsored call reverts (the app given `0`) | approved, quota charged, payer pays: **expected protocol behaviour**; with R7, the next request shows a strike | receipt `status 0`, `gasUsed × effectiveGasPrice`, sponsor event, bucket delta |
| B2 | sponsored calls, direct self-paid `willPay` calls and refusals interleaved | each fee attributed to the right payer; a direct call only touches the caller's own bucket; B untouched | per-tx attribution table: sender balance, receipt, sponsor events |
| C | two requests race for the last slot on the micro-pool | at most one approved | two receipts with their in-block order |
| Control | B sends a clean sponsored call | approved, B's quota usable | B's receipt and quota before and after |

The fee-attribution write-up never relies on the shared vault balance alone. It uses the tx type, receipts, sender balance changes and sponsor events, as the rules require.

## 7. What's in the repository

The planned layout changed during the build. The real one is in the README's [Repository layout](../README.md#repository-layout).

## 8. How Gasket compares to what already exists

| | Starter template | samigulec kit | windicitralestari | Abdulsalamtv | **Gasket** |
| --- | --- | --- | --- | --- | --- |
| Native `0x53` policy | yes | yes | partly (with 4337) | partly | **yes** |
| Composable rules | no | no | no | no | **yes** |
| Per-account buckets (B isolation) | per-sender budget | quota count | window per user | per-user cap | **buckets + groups** |
| Voucher bound to the full call (calldata hash, caps, expiry epoch, nonce, revocation) | idea only | voucher signer | no | no | **yes** |
| Revert strikes (trustless revert detection) | no | no | no | no | **yes** |
| Circuit breaker on locked balance | idea only | no | no | global cap | **yes** |
| Offline simulator + reusable boundary suite + invariants | no | unit tests | unit tests | unit tests | **yes** |
| Free approval preflight (eth_call from the sender) | target sim only | preview view | no | no | **yes** |
| Voucher service with optional x402 | no | no | no | no | **yes** |

## 9. Build plan (about 7 days)

| Day | Work | Done when |
| --- | --- | --- |
| 1 | read the rolling FAQ (activation, v18 vs v19), the kit katas; fork the 8-field interface | questions answered or logged |
| 2 | R1-R5 + `previewWillPay` + reason codes; SponsorSim core | per-rule tests green |
| 3 | R6-R9, `GasketAware`, boundary suite, invariants | `forge test` green offline |
| 4 | SDK + CLI (`preflight`, `send`, `attribute`, `status`, `deploy`, `fund`) | dry run works against Atlantic |
| 5 | live run: own sponsor, boundary A, B, C, the B control on TargetedSponsor | receipts in `evidence/` |
| 6 | voucher service, agent loop, status page, fee-attribution write-up, README | a fresh clone reproduces |
| 7 | reproduce with fresh keys, calibration numbers, audit, submit | submitted |

**Cut line if time runs short:** R6, the x402 voucher mode and the status page go first. The rules R1-R5, R7 and R8, SponsorSim, `verify` and the evidence pack are the core.

## 10. Risks and open questions

- **Activation.** A confirmed sponsored transaction came from a nonce-0 address, so "activated = nonce > 0" may be wrong. Gasket detects readiness by preflight. Ask in the FAQ.
- **v18 baseline vs v19 network.** Check that the `willPay` behaviour hasn't changed.
- **R7 needs a cooperating target.** It's opt-in, and the docs say so.
- **Browser wallets probably can't sign `0x53`.** The examples use app-held session keys, never a user's main key.
- **Multiple submissions per person:** unknown, so plan one.
