# Research log: Build Gasless on Pharos, Developer Challenge

Read on 2026-12-07. Mode: quick (a single 10-day technical bounty). Event type: **A, platform event** (Pharos native sponsorship is required). Builder: solo, AI-assisted, Nigeria-based (assumed from earlier work).

## Phase 0: frame

| | |
| --- | --- |
| Source | https://daffy-helicona-72b.notion.site/Build-Gasless-on-Pharos-Developer-Challenge-42be6346f1e880538bc4d1da4389ca72 (read through Notion's public page API, dump in `challenge.md`) |
| Dates | 07/12/26 to 17/12/26 (10 days). Days 1-2 warmup, 3-7 build, 8-9 cutoff + independent review, 10 results |
| Time left | about 7 days of build time from today |
| Network | Pharos Atlantic Testnet, chain 688689, gas token PHRS, baseline v18.0 |
| Prize | 1,500 PROS shared by the best five: 500 / 400 / 300 / 200 / 100. Accepted work can be merged into `PharosNetwork/examples` with author credit |
| Forms | registration https://forms.gle/7hU3vY5B9r3NMEKi7, submission https://forms.gle/MZh3wVj4VYKg8qb36 |

Assumption: PROS has a market value, but I did not look it up. The bigger prize may be the merge into the official examples repo and Pharos's attention.

## Phase 1: requirements matrix

**Hard requirements (every track):**
1. Pick one of three tracks and build something **reusable**.
2. A **boundary-verification script**.
3. **Confirmed on-chain receipts for at least two boundary cases** from A (identity and call isolation) and B (fee attribution and quota accounting). C (concurrency on the micro-pool) is an optional bonus.
4. A **successful Account B control transaction**.
5. **Independently reproducible**: reviewers rerun it with fresh accounts.
6. The repo has source, a README, verification scripts with exact commands, initial account and quota snapshots, explorer tx hashes and a short **fee-attribution write-up** using balances, receipts and settlement records. "Shared vault balance changes alone are not sufficient."
7. No keys, seed phrases or credentials in the repo.

**Scored criteria:** practical engineering value (useful and reusable), boundary verification (clear on-chain evidence), reproducibility.

**No credit:** transaction farming, extra wallets, an unchanged starter example. "Using your own legitimate quota or confirming documented revert deductions does not constitute a vulnerability."

**Hidden rubric:** reviewers reproduce with **fresh accounts**, so anything tied to the builder's own accounts or a private server fails. Quotas are **fixed for the round, with no top-ups or resets**, so wasted probes cannot be undone.

**Organiser's own words about gaps** (starter kit, `QuotaGuardSponsorTemplate.sol`): "Verify an off-chain EIP-712 signed voucher or Merkle proof inside `ctx.payerData`", "circuit-breaker / dynamic per-epoch global budget caps tied to `lockedBalance()`", "Restrict who can invoke `willPay` so self-paid 0x02 external callers cannot mutate quota state". Agent loop: "TODO: broadcast, poll receipt, and add quota-exhausted fallback UX".

## Phase 2: surface map (verified)

Protocol (starter kit README and `ISponsor.sol`):
- Type **`0x53`** sponsored transaction. The sender must be **activated** first (nonce > 0). `msg.sender` is preserved.
- `willPay(PaymentContext)`, selector **`0x1e0cf379`**. 8 fields: `chainId, sender, nonce, gasLimit (uint64), maxFeePerGas, maxPriorityFeePerGas, Call[] calls (to,value,data), payerData`. **Corrected 2026-12-08:** the starter kit's names (`nonce, contextFlags, gasLimit, maxFeePerGas`) were wrong; see "PaymentContext field order" below.
- `willPay` runs **during validation, before the target call**. Its storage writes **persist even if the target reverts**.
- The upfront reservation is `gasLimit * maxFeePerGas`. The `SponsorRegistry` settles `gasUsed * effectiveGasPrice` at block end. An app revert still burns quota and the payer still pays.

On-chain, read live today over RPC (`https://atlantic.dplabs-internal.com`, `eth_chainId` = `0xa8231` = 688689):

| Contract | Address | What I found |
| --- | --- | --- |
| FaucetSponsor (warmup) | `0x0873…1356`, UUPS proxy → impl `0x2685…f585` | `willPay` (0x1e0cf379), `currentPeriod`, `periodSeconds` = 86400, `setLimit(uint96)`, `allowanceOf(address)`, `claim`, `sweepStale`, `setMaxGasPrice`, `fundAndLock`, `lockedBalance` ≈ 1,000 PHRS |
| TargetedSponsor (core) | `0x78e4…da66`, UUPS proxy → impl `0x1c3e…fdc7` | `willPay`, `sponsoredTarget(address)`, same vault functions, `lockedBalance` ≈ 1,000 PHRS |
| SponsorRegistry | `0x6971…f6c5`, UUPS → impl `0x9a68…f21a` | AccessControl, `lockFor(address)` payable, `lockedBalanceOf`, `withdrawalOf`, `getConfig(string)`, `cfg()`, `setMaxGasPrice`, pause |

Both sponsors share one owner, `0x014d…f4d5`. The selectors were recovered from the bytecode and looked up in the openchain signature database.

**Already built:**
- **The official-looking starter kit** (`code-tsao/pharos-sponsored-tx-challenge-starter-kit`, 2026-12-03): a `0x53` RLP encoder and signer, `./lab inspect` (3-layer fee attribution), `gas_sizer` (ceil(estimate × 1.2)), `SponsoredPreflightGuard`, an agent-loop starter, `QuotaGuardSponsorTemplate`, the three boundary katas and `proof-pack` (secret scan + `SUBMISSION_PROOF.md`).
- `PharosNetwork/examples` (2026-07-31): no sponsorship examples yet, but it does have **`skills/x402-pharos`**, which supports Atlantic (688689). Pharos markets an "Agent Native" upgrade where agents pay their own gas.

**Limits and unknowns (spikes):**
- **S1:** what `msg.sender` does `willPay` see during `0x53` validation (a protocol address, the registry, or the tx sender)? One competitor assumes `msg.sender == ctx.sender`. It decides how to block direct self-paid `willPay` calls.
- **S2:** can a self-deployed sponsor be registered and funded with `lockFor` by anyone, or is a role needed (the registry has AccessControl)?
- **S3:** which USDC and facilitator exist for x402 on Atlantic? The skill says "provided by user".
- **S4:** browser wallets (MetaMask and others) cannot sign a custom type `0x53`, so a web dApp needs a session or burner key. That's an assumption, likely true.

## Phase 3: the field (GitHub, 2026-12-07)

| Repo | Pushed | Track | What it does | Strength |
| --- | --- | --- | --- | --- |
| samigulec/pharos-sponsor-kit | 12-06 | 2 | `pharos-guard` CLI: 0x53 SDK, preflight guard, receipt fee-attribution auditor, registry pool monitor, boundary A/B/C harness, unit tests | **strong**: covers the whole Track 2 list |
| windicitralestari01-cmd/pharos-gasless | 12-07 | 1 | QuotaWillPayPolicy + **ERC-4337 paymaster** + relayer | medium; mixes in 4337, not native |
| Abdulsalamtv/pharos-gasless | 12-06 | 1/3 | WillPayPolicy + paymaster + executor + board dApp; says "there is no official willPay spec" | weak on the native path (written before the kit came out) |
| syariffadilla/pharos-sponsor-desk | 10-26 | n/a | EIP-7702 relayer, not native 0x53 | off-target |
| code-tsao starter kit | 12-03 | all | the baseline everyone starts from | baseline |

**Obvious ideas** (what most entrants will ship): the template with a voucher added; a CLI auditor (already done twice); a pool monitor (done); a minimal "gasless guestbook / counter" dApp from the agent-loop starter; a 4337 paymaster relabelled. Track 2 is already crowded by one strong entry. Track 1 is likely the most crowded once the event opens (the template invites small edits). Track 3 has the fewest strong entries so far.

**Jury taste** (first edition, so this comes from proxies): an engineering jury that will **reproduce your scripts**. The rubric is about engineering value, verification and reproducibility. Winners will look like libraries Pharos can merge into `examples`: clean, tested, reproducible, honest about expected behaviour versus real bugs. Consumer polish matters little.

## Phases 4-5: candidates and kills (one line each)

1. Template + voucher only: **killed**, the starter literally suggests it, so it will be the most common entry.
2. CLI fee auditor: **killed**, the starter's `inspect` and samigulec already do it.
3. Pool monitor dashboard: **killed** as a main entry (samigulec monitor). It could be a small add-on.
4. 4337 paymaster: **killed**, not native `0x53`.
5. **PolicyKit + SponsorSim** (composable policy modules + an offline simulator of reserve/settle/revert semantics + live boundary proofs): **kept**, recommended.
6. **viem/ethers "sponsored" transaction plugin + wagmi hook** with a quota-free approval preflight (`eth_call` of `willPay` under a state override): **kept**, alternative.
7. **x402 gas station agent** (zero-PHRS agent; activation; gasless actions; when quota runs out it buys a voucher batch over x402): **kept**, alternative and conditional on S3.
8. Revert-rate-aware sponsor (penalise senders whose sponsored calls revert): **merged into 5** as a module, but `willPay` cannot see outcomes directly, so it needs a settle hook. Spike first.
9. Merkle allowlist airdrop-gas sponsor: **merged into 5** (Merkle proof in `payerData`).
10. Per-app reserved quota buckets (isolation so A cannot touch B): **merged into 5**; it maps straight onto the "B intact" boundary.
11. Browser `0x53` signing via a session key: **merged into 6 and 7** as the dApp path.
12. Telegram alert bot for pool depletion: **killed**, the wrong form for an engineering jury, and the monitor already exists.

## Day-1 spike results (2026-12-07, read-only, no keys used)

| Spike | Result | How it was checked |
| --- | --- | --- |
| **S1: who is `msg.sender` inside `willPay`?** | **The transaction sender.** The official FaucetSponsor returns `true` only when called with `from = ctx.sender`; from any other caller (random, registry, zero, the sponsor itself) it returns `false`. So during `0x53` validation the protocol calls `willPay` *as the sender*, and a direct self-paid `willPay` call by the same sender passes the same check, mutating only **that sender's own** quota. | `eth_call` of `willPay` on both sponsors from 5 callers, with a real sender (`0x6096…cf75`) seen in a confirmed `0x53` tx |
| **S2: can anyone fund a self-deployed sponsor?** | **Yes.** `SponsorRegistry.lockFor(address)` is permissionless (succeeds from a random funded address for any sponsor). | `eth_call` with a value and a balance state override |
| **Preflight without spending quota?** | **Yes, via `eth_call` of `willPay` from the sender.** `eth_estimateGas` with `payer` does **not** reject unapproved senders (it returns an estimate anyway), so it can't be used to predict approval. The payer adds about 5.3k gas (`willPay` overhead), so gas sizing must include it. (Later finding, 2026-12-12: without an explicit `gas` the estimate fails for any sponsor with a gas cap, because the node runs `willPay` at the block gas limit; see that day's entry.) | `eth_estimateGas` with/without `payer`, approved vs unknown sender |
| **S3: x402 on Atlantic** | **Possible, self-hosted.** Atlantic USDC `0xcfC8330f4BCAB529c625D12781b1C19466A9Fc8B` (name "USDC", version "2", 6 decimals) supports EIP-3009 (`authorizationState` answers), so the x402 exact scheme works. There is **no hosted facilitator**: the docs show you running your own. A testnet USDC faucet is unconfirmed. | `eth_call` to the token; docs `token-registry.md`, `x402-atlantic-testnet.md` |
| **S4: can browser wallets sign `0x53`?** | **Unconfirmed, very likely no** (wallets only sign known types and drop unknown fields such as `payer`). A web app needs an app-held session key. | assumption |
| **Activation** | **Open question.** The kit treats "activated" as `nonce > 0`, but a confirmed sponsored tx (`0xbda4…e2fe`) was sent with **nonce 0**, so activation may be a protocol flag (accounts are "pre-activated"). Ask in the rolling FAQ; detect it by preflight, not by nonce. | `eth_getTransactionByHash` |
| **Version drift** | Atlantic upgraded to **v19 on 2026-12-02**; the campaign baseline is **v18.0**. Re-check behaviour against the FAQ. | `PharosNetwork/resources/atlantic.version` |
| Multiple submissions per person | Not stated in the rules. Ask in Discord. | |

Other facts: `0x53` carries **one** call (to, value, data), though `PaymentContext.calls` is an array. The sponsor event topic `0x7aeb3a6f…` is emitted on each approval. `getLogs` is capped at 1,000 blocks. `debug_traceTransaction` is not available on the public RPC.

**2026-12-08 check:** `eth_gasPrice` on the public RPC returned `0x2540be400` (10 gwei). Gasket's default fee cap was 2 gwei, which would have refused every call with `FEE_TOO_HIGH`, so the defaults are now a 20 gwei cap and 0.02 PHRS buckets. Re-read the gas price before each live run.

**2026-12-08, per-sponsor gas price cap (found by the first live rehearsal):** the node refused every 0x53 to a freshly deployed Gasket sponsor with JSON-RPC error `-32600`, `errcode: 165, errmsg: TX_SPONSOR_GASPRICE_TOO_HIGH`, even at 1 gwei. The SponsorRegistry implementation (`0x9a68E7eDAB08168e5F9Cdd943d4290B1AD4af21a`) has `setMaxGasPrice(uint256)` (selector `0xd2fa635e`) and `maxGasPriceOf(address)` (`0xf96f3820`). `maxGasPriceOf` returned 0 for our new sponsor and 20 gwei (`20000000000`) for both FaucetSponsor and TargetedSponsor, whose implementations each have their own `setMaxGasPrice(uint256)`. So the cap is per sponsor, set by the sponsor contract itself, 0 by default, and the node refuses a 0x53 whose `maxFeePerGas` is above the payer's cap. The error came back for requests `willPay` would also refuse, so the node seems to check the cap first (assumption). Also: real sponsored txs use `maxFeePerGas` = base fee (1 gwei), while `eth_gasPrice` reports 10 gwei, and the transfers we sent paid an effective price of 1 gwei. Checked with `eth_getStorageAt` (EIP-1967 slot), `eth_getCode`, `eth_call` and the openchain signature database.

**2026-12-08, sponsor water level:** with 0.015 PHRS locked, `eth_estimateGas` with `payer` set to our new sponsor fails with `-32600`, `errcode: 164, errmsg: TX_SPONSOR_BELOW_WATER_LEVEL`. The previous sponsor, with 0.05 PHRS locked, estimated fine. So the node requires a minimum locked balance, somewhere between 0.015 and 0.05 PHRS (exact value unknown; it may depend on the gas price cap). `registry.cfg()` returns `0x3100000000000000000000000000000000000000`, which looks like a system config contract; not read yet. Withdrawal is two steps: `withdraw(amount)` queues it (`withdrawalOf` returns the amount and an unlock block about 140 blocks later), then `claim()` after that block.

**2026-12-08, PaymentContext field order (critical, fixed).** The protocol spec, [PharosNetwork/pharos-proposal `proposals/sponsored_transaction.md`](https://github.com/PharosNetwork/pharos-proposal/blob/main/proposals/sponsored_transaction.md) (commit `64682a4`, 2026-10-27), orders the fields `chainId, sender, uint64 nonce, uint64 gasLimit, uint256 maxFeePerGas, uint256 maxPriorityFeePerGas, calls, payerData`. The starter kit's interface, which Gasket first followed, has the same types (so the same selector) but different names: `nonce, contextFlags, gasLimit, maxFeePerGas`. Checked against the live FaucetSponsor without sending anything: an `eth_call` with a state override puts [`probes/LayoutProbe.sol`](probes/LayoutProbe.sol) at an unused address; it calls `willPay` with neutral fields f4, f5, f6 and returns the allowance charged. Results (inside `eth_call` the base fee is 0):

| f4 | f5 | f6 | charged | spec: f4 x min(f5, base + f6) | starter kit: f5 x f6 |
| --- | --- | --- | --- | --- | --- |
| 100000 | 2e9 | 0 | 0 | 0 | 0 |
| 100000 | 3e9 | 5e8 | 5e13 | 5e13 | 1.5e18 |
| 100000 | 2e8 | 5e8 | 2e13 | 2e13 | 1e17 |

So the node passes the spec's order. With the old names, Gasket would have read the fee as the gas limit and refused every real request (GAS_LIMIT_TOO_HIGH). Our own preflight could not catch it, because the SDK encoded the context with the same wrong names. A forked anvil could not be used: Atlantic's RPC rejects anvil's block parameter (`PARAM_VERIFY_ERROR`). The same finding was reported by other entrants (TriplePlayLabs, GhyExalt).

**2026-12-08, organiser reply (Discord):** "The water-level formula is M x G x maxGasPrice." For the B control: read `sponsoredTarget(B)` on TargetedSponsor and check that app's ABI or source for the function; use a positive integer (0 reverts). PHRS for self-deployed sponsors and local simulation as evidence: they will ask the tech team. From the spec: M and G come from chain config (`consensus.max_block_txs_size` = 1000 on Atlantic per another entrant's read of `0x3100…0000`), so W = 1000 x G x P; our bound puts G between 10.8M and 50M. Also from the spec: a vault with a pending withdrawal is not eligible, and top-ups or cap changes take effect from the next block.

**2026-12-08, the water level scales with the sponsor's gas price cap.** Same sponsor, 0.065 PHRS locked, `eth_estimateGas` with `payer`, changing only the registry cap (via `setConfig`): 20, 1, 0.07, 0.06, 0.01, 0.007 and 0.006 gwei all fail with `TX_SPONSOR_BELOW_WATER_LEVEL`; 0.001 gwei passes (estimate 178,448 gas). An explicit `gas` field changes nothing. So the minimum locked balance is about `maxGasPriceOf(sponsor) × K`, with K between 1.08e10 and 6.5e10 gas (the official sponsors, 20 gwei cap and about 1,000 PHRS locked, bound K at 5e10 or less). The cap cannot usefully go below the base fee (1 gwei), so **a self-deployed sponsor needs roughly 11 to 50 PHRS locked** before the node accepts any request for it. K itself is an inference from these points, not a published value: ask in the FAQ. The old sponsor estimated fine because its cap was 0.

## 2026-12-10, Step 2 opened: "build and verify" (Step 2 guide + starter kit v0.20.0)

Source: the organiser's Step 2 guide (gist `code-tsao/92d422995552b995c03150009f3c9249`, "Step 2 is live: build and verify") and starter kit v0.20.0, both read over the web on 2026-12-10. Addresses and ABIs below come from the kit's `config.atlantic.json`, `contracts/ChallengeSponsor.sol` and `contracts/ReferenceApp.sol`. Not re-verified on-chain yet: confirm with `eth_getCode` / `eth_call` before the live run.

**The model changed.** Step 2 replaces the per-wallet `sponsoredTarget(B)` map on TargetedSponsor with a shared, quota-metered sponsor and one fixed target:

| Contract | Address | Role |
| --- | --- | --- |
| ChallengeSponsor | `0xfa219F1493D5ee63cEbC266327E40F0A299D431B` | carries the A/B/C quotas; approves exactly one call to its `allowedTarget` with `allowedSelector`, zero value, `gasLimit <= maxGasLimitPerTx`; reserve `gasLimit * maxFeePerGas` |
| ReferenceApp | `0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983` | the only allowed target. `run(uint256 input) pure returns (uint256)`: returns input, reverts `ZeroInput()` on 0, emits no event. Also `ping() pure returns (bool)` |
| FaucetSponsor | `0x0873E89858D3B08da1B7Bd63a8846a12FfdB1356` | Step 1 warmup, unchanged |
| TargetedSponsor | `0x78e4F60a08118F57b63f063bAC296cC38a4adA66` | still exists (allowlisted contracts, no per-wallet quota), but is no longer the B control |
| SponsorRegistry | `0x6971878d08a820dcd2ac83a879752788ade4f6c5` | unchanged |

ChallengeSponsor read surface: `remainingBudgetWei(address) view returns (uint256)` (per-wallet quota, in wei of reservation), `allowedTarget()`, `allowedSelector()`, `maxGasLimitPerTx()`, `paused` (bool), `lockedBalance()`, `vaultStatus() returns (lockedWei, maxGasPriceWei, pendingExitWei, exitReadyBlock)`, and a read-only preview `checkPayment(ctx) returns (Decision, reserveWei, remainingWei)`. Approval event: `QuotaReserved(sender, nonce, reservedWei, remainingWei)`.

**Quotas (ChallengeSponsor):** A 0.02, B 0.01, C 0 PROS. A is for experiments, B is the clean-success control sent once and reused, C is the 0-budget rejection wallet. Top-ups are requested in the group; a `run(1)` at 10 gwei reserves about 0.000535 PROS, a `run(0)` probe about 0.0015 PROS.

**B control (answers the open question):** ChallengeSponsor pays B's `ReferenceApp.run(1)`. There is no `sponsoredTarget` lookup any more. `run` is `pure`, so the control's evidence is the receipt (status 0x1) plus `QuotaReserved` and B's `remainingBudgetWei` before and after. The B control does not count as a boundary.

**PaymentContext field 6 (answers the open question):** canonical name is `effectivePriorityFeePerGas` (kit ISponsor.sol, v0.19.0). Not `contextFlags`, not `maxPriorityFeePerGas`. Same 8-field order and types we already use, so our positional reads were correct; the contract interface is renamed to match (2026-12-10). The SDK keeps the local key `maxPriorityFeePerGas` (viem encodes the tuple by position).

**Token:** the kit declares the native token symbol `PROS` (chain 688689), and all budgets are quoted in PROS. Our earlier notes say PHRS (from the challenge Notion page). Treat PROS as the Step 2 term; the two name the same native gas token. Code still labels it PHRS in places (cosmetic, tracked in STATUS).

**Water level:** the guide gives round figures, roughly 200 PROS locked at a 10 gwei cap and 400 PROS at 20 gwei. This matches our 2026-12-08 bound of about 11 to 50 at 1 gwei. No exact formula is published ("hackathon style, won't detail"). A self-deployed Track 1 sponsor needs funding above this; request it by email (below).

**Funding (answers the open question):** not via the form. Email `code@pharos.xyz`, subject `Track 1 funding: <team>`, by Wed Dec 16 23:59 UTC+8. Include the public repo, the sponsor address (or "not deployed yet") and the gas-price cap. Code is reviewed by AI and the Pharos team before funding. A lower cap means a lower water level, so state 1 gwei. Until funded, prove rules locally and meet the on-chain requirement against ChallengeSponsor. BYO wallets: email `BYO wallets: <team>` with A and B addresses and a signature of `Pharos Step 2: <team>`; both must be activated.

**Submission (answers "is sim + shared-sponsor evidence acceptable?"):** yes. Required: one reusable deliverable; two boundaries relevant to the work, at least one with on-chain evidence (a receipt, or `remainingBudgetWei` read at stated block heights before and after); the other boundary may be a reproducible preflight decision (inputs, decision, reason); plus one successful B control tx. Submit source, SUBMISSION_PROOF.md and evidence, no private keys. Re-run boundaries against ChallengeSponsor if you submitted earlier. Submit form: https://forms.gle/MZh3wVj4VYKg8qb36.

**Activation (answers the open question):** "if the address has any initial transactions present, it is activated, like any other chain." So activation = the account has sent at least one tx. Detect by preflight, not by a nonce assumption.

**RPC:** default `https://atlantic.dplabs-internal.com`, 500 req / 5 min, max 64 pending per sender. Recommended: set a free ZAN or Alchemy URL in `.env`.

**Deadlines (UTC+8):** Wed Dec 16 23:59 email requests (allowlist, Track 1 funding, BYO wallets); Thu Dec 17 last allowlist batch and funding decisions; Fri Dec 18 last quota top-ups; Sat Dec 19 23:59 (15:59 UTC) submissions close; around Dec 26 winners.

**2026-12-10, organiser clarification (relayed by the developer): there is no shared public race-pool sponsor.** `racePoolSponsor` / `PHAROS_RACE_POOL_SPONSOR` is intentionally left blank. Reason given: `challenge:03` tests two wallets racing for a single shared remaining slot that one run consumes, whereas ChallengeSponsor gives A and B independent per-sender budgets, so their transactions stay parallel and A never touches B's quota. The organiser confirms `challenge:03` is **optional and not required for judging**: a submission needs only its two boundaries (at least one on-chain) plus the one clean B control, all of which ChallengeSponsor already covers. To run `challenge:03` live you must build your own Track 1 sponsor that implements a shared or bucketed quota (for example two authorised senders sharing one slot), request vault funding by email (`code@pharos.xyz`, subject `Track 1 funding: <team>`), and set `PHAROS_RACE_POOL_SPONSOR` to that deployed sponsor; send B's control on ChallengeSponsor first so the control receipt is already saved. Bonus C as a "micro-pool" is gone; C is only the rejection wallet. Our offline proof (`contracts/test/GasketRace.t.sol`) stands as the `challenge:03` evidence unless the developer chooses to deploy a shared-quota sponsor and run it live.

## 2026-12-12, Track 1 funding granted (organiser email, relayed by the developer)

Source: reply from the organiser ("Code", `code@pharos.xyz`) to our Track 1 funding request, pasted by the developer on 2026-12-12. Checked on-chain the same day (read-only).

- The organiser verified all three sponsor-policy fixes in `GasketSponsor.sol` and that `maxGasPriceOf` is 2 gwei for `0x7cc3fcc82c8ff8d12af274970d85a70a27864817`.
- They locked **45 PROS** for it via `SponsorRegistry.lockFor`: lock tx `0xf309378302bd3ac651bc65fc01cde7c0355847849769f2be69101cffe6ff248e`, block 34503325. **Verified:** the receipt is in block `0x20e7a9d` (34503325), sent from `0xad03fe9b8b61a5b8a840f092e993370e214cec6b`, with a registry log carrying `0x270801d946c940000` (45e18 wei); `gasket status` reads `locked in registry: 45` for our sponsor.
- **Water level at a 2 gwei cap is 40 PROS** by the organiser's own figure ("40 PROS floor at 2 gwei + 5 PROS buffer"). With W = M x G x P, M = 1000 and P = 2 gwei, that gives G = 20M, inside our measured 10.8M to 50M range. This is the first exact floor the organiser has stated; treat it as their number, not a published formula.
- Live-use condition: keep `maxFeePerGas <= 2 gwei` (the SDK sends 1 gwei, so this holds).
- Submission due Sat 2026-12-19 23:59 UTC+8 at https://forms.gle/MZh3wVj4VYKg8qb36 (unchanged).
- **`eth_estimateGas` with a payer and no `gas` fails for any capped sponsor (checked 2026-12-12, Alchemy and public RPC).** Sender A, target our counter `increment(1)`: with `payer` = our sponsor and no `gas`, the node answers `execution reverted:` with empty data; the same call without `payer` estimates 96,344; with `gas: 200000` it estimates 164,401. ChallengeSponsor behaves the same: `run(1)` with no `gas` reverts empty, with `gas: 100000` it estimates 41,152. Reading: the node runs `willPay` with the block gas limit as `gasLimit`, the sponsor's gas cap refuses it, and the refusal surfaces as an empty revert. Preflight now sends `gas` at the payer's cap.
- **A never-used address cannot be sponsored (checked live 2026-12-12).** A wallet generated on the spot (nonce 0, balance 0) sent `increment(1)` as a `0x53` with our funded sponsor as payer. Preflight and `eth_estimateGas` with the payer both passed, but `eth_sendRawTransaction` was refused: `errcode: 80004, errmsg: INVALID_ACCOUNT_ADDRESS`. Nothing was charged. So "activated" means the address exists in state; a faucet transfer is enough to create it (assumption: we did not test a receive-only address separately). Preflight now fails the `account` step when nonce and balance are both 0.
