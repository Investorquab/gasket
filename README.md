# Gasket

**A sponsor contract for Pharos that pays your users' gas without leaking your budget.** You choose which calls you pay for, how much each user may spend, and who may ask. Gasket enforces it inside `willPay`, explains every refusal with a reason code, and comes with the tools to test it for free and prove it on-chain.

Built for the **Build Gasless on Pharos** developer challenge, Track 1 (custom `willPay` policy contract), on Pharos Atlantic testnet (chain `688689`). Amounts are in PHRS, Atlantic's native token (the challenge's Step 2 starter kit calls it PROS).

**Landing page: https://gasket-demo.vercel.app**

| | |
| --- | --- |
| Landing page | https://gasket-demo.vercel.app |
| Contract | [`GasketSponsor`](contracts/src/GasketSponsor.sol): 9 composable rules, reason codes, config kept in step with the SponsorRegistry |
| Atlantic policy | `willPay` reads no block clock, makes no external calls and writes no shared hot slot: the three published sponsor-policy rules, mapped to code and proven in [`docs/POLICY_COMPLIANCE.md`](docs/POLICY_COMPLIANCE.md) |
| Live on Atlantic | policy-compliant sponsor [`0x7cc3…4817`](https://atlantic.pharosscan.xyz/address/0x7cc3fcc82c8ff8d12af274970d85a70a27864817), counter [`0xc749…971c`](https://atlantic.pharosscan.xyz/address/0xc749c173a07104e4fc632fd8e71d6b104fa6971c) (record: [`contracts/deployments/688689.json`](contracts/deployments/688689.json)). The organiser reviewed the code and locked 45 PHRS for it (Track 1 vault funding) |
| Live proof | [all 12 steps passed on Atlantic (10 boundary cases, 2 B controls)](evidence/run-2026-12-12T21-07-31-204Z/SUBMISSION_PROOF.md) as real sponsored `0x53` transactions (2026-12-12), plus the official B control on ChallengeSponsor: [`0x4d84…05fc`](https://atlantic.pharosscan.xyz/tx/0x4d84e9a6331d07de046a1572fb56c98b3b24fce85fb8bf13267753d2058405fc) |
| Try it | send a real sponsored transaction from a fresh wallet through our funded sponsor's shared trial bucket: [Try the live sponsor](#try-the-live-sponsor) |
| Tests | 75 contract tests (45 rule tests incl. fuzzing, 9 boundary cases x 2 access modes, 4 invariants, the race boundary, a 5-test security suite and a 2-test [policy-compliance](docs/POLICY_COMPLIANCE.md) proof), 35 SDK tests, 34 CLI tests, 7 voucher-service tests: `pnpm check` |
| Tooling | TypeScript SDK, the `gasket` CLI (deploy, configure, fund, bump-epoch, preflight, send, attribute, verify, evidence), SponsorSim offline test harness, and an x402 gas station |
| Protocol findings | 6 Atlantic behaviours checked on-chain and recorded with sources in [`docs/research/RESEARCH.md`](docs/research/RESEARCH.md) |

## Contents

- [Why this exists](#why-this-exists)
- [What it does](#what-it-does)
- [How a sponsored call is checked](#how-a-sponsored-call-is-checked)
- [The rules](#the-rules)
- [Atlantic policy compliance](#atlantic-policy-compliance)
- [The tools](#the-tools)
- [The x402 gas station](#the-x402-gas-station)
- [What we learned about Atlantic](#what-we-learned-about-atlantic)
- [Architecture](#architecture)
- [Security](#security)
- [Try the live sponsor](#try-the-live-sponsor)
- [Run it locally](#run-it-locally)
- [Use it on Atlantic](#use-it-on-atlantic)
- [Extend it](#extend-it)
- [Repository layout](#repository-layout)
- [Planned after the hackathon](#planned-after-the-hackathon)
- [Limitations](#limitations)
- [Credits and licence](#credits-and-licence)

## Why this exists

On Pharos, a transaction of type `0x53` names a **sponsor** (payer) contract. Before the transaction runs, the network calls the sponsor's `willPay(PaymentContext)`, as the sender, and the sponsor answers yes or no. If it says yes, it pays the gas.

That makes onboarding easy: users need no gas token. It also makes the sponsor a pot of money that anyone can try to spend. Four protocol facts make it easy to get wrong:

1. **An approved call that reverts still costs the sponsor**, and its writes in `willPay` stay. A user whose calls keep failing drains the budget.
2. **The reservation is `gasLimit x maxFeePerGas`.** An inflated gas limit locks budget even if little gas is used.
3. **`willPay` sees the whole call** (target, value, calldata), but an EOA payer's signature does not bind them. The protocol spec says so in its security notes; only a contract payer can scope sponsorship to a call.
4. **Live testing spends real, fixed quota.** In this challenge the A and B quotas cannot be topped up.

Gasket answers each one: rules that bound what is paid for and by whom, strikes for accounts whose sponsored calls revert, an offline simulator so rules are tested before they cost anything, and a boundary runner that proves them on-chain.

## What it does

The final run on Atlantic, 2026-12-12, from `gasket verify --broadcast --control` (real sponsored `0x53` transactions, shortened; full proof in [`SUBMISSION_PROOF.md`](evidence/run-2026-12-12T21-07-31-204Z/SUBMISSION_PROOF.md)):

```text
A2    [A] A calls a target that is not on the allowlist (the sponsor itself)
      expect refused (TARGET_NOT_ALLOWED); preflight predicts refused (TARGET_NOT_ALLOWED)
      outcome sender-paid, paid by sender, fee 0.000036443 PHRS
      PASS B untouched: B remaining 20000000000000000 -> 20000000000000000
      PASS no approval: no Sponsored event
B1    [A] A calls increment(0): approved, then the target reverts
      outcome sponsored-revert, paid by sponsor, fee 0.000083989 PHRS
      PASS sender bucket charged: A remaining 20000000000000000 -> 19800000000000000
      note: expected protocol behaviour: an approved call that reverts still costs the sponsor and A's bucket
B2c   [C] C asks for sponsorship (zero quota)
      expect refused (NO_BUCKET); preflight predicts refused (NO_BUCKET)
      outcome sender-paid, paid by sender, fee 0.000044819 PHRS
      PASS A untouched: A remaining 19506048000000000 -> 19506048000000000
CTL2  [B] B sends the required control on ChallengeSponsor -> ReferenceApp (run(uint256))
      outcome sponsored-success, paid by sponsor, fee 0.000034266 PHRS
All steps passed.
```

And a free preflight before anything is signed, here against the official FaucetSponsor:

```text
  PASS  target   the call simulates without reverting
  PASS  gas      estimate 105974 with the payer, limit 127169 (+20%)
  PASS  fee      maxFeePerGas 1000000000 wei is within the payer's registry cap 20000000000
  PASS  funding  locked 999.998185525 PHRS, ... eligible (the gas estimate with this payer passed)
  PASS  sponsor  willPay approves (eth_call from the sender)
  => would be sponsored
```

## How a sponsored call is checked

```mermaid
sequenceDiagram
    participant U as Sender
    participant N as Pharos node
    participant R as SponsorRegistry
    participant G as GasketSponsor
    participant T as Target contract
    U->>N: signed 0x53 (to, data, gasLimit, maxFee, payer, payerData)
    N->>R: payer funded above its water level? maxFee within its gas price cap?
    N->>G: willPay(ctx) as the sender
    G->>G: rules R9, R1, R2, R7, R4, R5 or R6, R3, R8, in order
    alt every rule passes
        G-->>N: true (reserve gasLimit x maxFee from the bucket)
        N->>T: run the call
        T->>G: ack(sender) on success (GasketAware)
        N->>R: settle gasUsed x effectiveGasPrice from the payer's locked balance
    else a rule refuses
        G-->>N: false (emits Refused with the reason code)
    end
```

Why it is safe: `willPay` only ever charges the **sender's own** bucket, it checks that it is called by the sender named in the context (a spoofed sender is refused with `WRONG_CALLER`), and every reservation is checked against the bucket before it is written. A sender calling `willPay` directly, outside a `0x53`, runs the same rules and can only spend its own bucket and only earn its own strikes. Four invariants hold this under random sequences of calls by A, B and a stranger C: B's budget is never touched by others, C is never sponsored, the sponsor pays only for approved calls, and no bucket goes over its budget. (The invariants run with no default bucket. The live sponsor now also has a shared trial bucket for strangers: see [Try the live sponsor](#try-the-live-sponsor).)

## The rules

Each rule is off or permissive until configured, so you switch on only what you need. Full guide: [`docs/POLICY_GUIDE.md`](docs/POLICY_GUIDE.md).

| Rule | What it stops | Refusal codes |
| --- | --- | --- |
| R1 call allowlist | paying for calls to contracts or functions you never meant to sponsor, or calls that send value | `TARGET_NOT_ALLOWED`, `VALUE_NOT_ALLOWED` |
| R2 gas and fee caps | inflated gas limits and fees that lock budget (global and per function) | `GAS_LIMIT_TOO_HIGH`, `FEE_TOO_HIGH` |
| R3 budget buckets | one user, or one group, taking everyone's share; budgets reset each period | `NO_BUCKET`, `BUCKET_EMPTY` |
| R4 rate limit and cooldown | bursts of calls | `RATE_LIMITED`, `COOLDOWN` |
| R5 vouchers | anyone without a pass from your server; the EIP-712 voucher binds sender, target, function, calldata hash, gas and fee ceilings, expiry epoch and a one-time nonce; EOA signer (no external calls in `willPay`) | `VOUCHER_MISSING`, `VOUCHER_INVALID`, `VOUCHER_EXPIRED`, `VOUCHER_USED` |
| R6 Merkle allowlist | addresses not on your list | `NOT_ON_ALLOWLIST` |
| R7 revert strikes | accounts whose sponsored calls keep reverting (each revert still costs the sponsor) | `STRIKED_OUT` |
| R8 circuit breaker | spending past a total per period (sharded across 8 sender buckets), or below a floor of locked funds | `GLOBAL_CAP`; `LOW_BALANCE` from `previewWillPay` and preflight only, since `willPay` makes no registry call |
| R9 pause | everything, at once | `PAUSED` |

`previewWillPay` returns the decision, the first refusing rule and the reservation without writing anything, so apps and tools can explain a refusal before the user signs.

## Atlantic policy compliance

Pharos sets a policy for what `willPay` may do, so the network can schedule sponsored transactions safely, and a sponsor that breaks it cannot be funded. Gasket meets all of it, and proves it:

- **No block-clock reads.** Budget periods, rate windows, cooldowns, strike cool-off and voucher expiry use an owner-bumped epoch (`gasket bump-epoch`, see [`docs/EPOCH_KEEPER.md`](docs/EPOCH_KEEPER.md)), not `block.timestamp`.
- **No external calls in `willPay`.** Vouchers and proofs decode inline, signatures verify with `ECDSA.tryRecover` (EOA signers), and the locked-balance check sits in the off-path `previewWillPay`.
- **No shared hot storage slot.** The circuit breaker is sharded across eight per-sender buckets.

`forge lint src/` enforces the no-clock rule, and [`contracts/test/security/GasketPolicy.t.sol`](contracts/test/security/GasketPolicy.t.sol) proves `willPay` approves with every registry read reverting, and that wall-clock time never rolls a budget. Each rule is mapped to code and to the published policy text in [`docs/POLICY_COMPLIANCE.md`](docs/POLICY_COMPLIANCE.md).

## The tools

| Command | What it does |
| --- | --- |
| `gasket init` | writes `gasket.config.json` (the rules) and `.env.example` |
| `gasket deploy [--broadcast]` | deploys the sponsor (and an example target), then applies the config |
| `gasket configure [--broadcast]` | makes the live sponsor match the config file: caps, call rules, buckets and members, ack targets, voucher signer, access mode. Shows the plan first, sends only what differs, and revokes entries removed from the file |
| `gasket fund <PHRS> [--broadcast]` | locks PHRS for the sponsor in the SponsorRegistry |
| `gasket bump-epoch [--broadcast]` | advances the epoch by one, rolling budgets, windows and cooldowns forward (owner only) |
| `gasket set-epoch <n> [--broadcast]` | sets the epoch marker directly (owner only) |
| `gasket status` | caps, buckets, locked balance, current epoch and whether the sponsor is above its water level |
| `gasket check-account <addr>` | an account's bucket, remaining budget and strikes |
| `gasket preflight` | free checks before signing: target simulation, gas with the payer, the payer's registry gas cap, funding, approval with reason, budget |
| `gasket send [--broadcast]` | preflight, sign a `0x53` locally, broadcast, attribute the fee |
| `gasket voucher issue` | signs a voucher bound to one exact call |
| `gasket attribute <tx>` | who paid: type, receipt, sender balance (with the sender's other txs in the block solved out), and the payer's locked balance reconciled against every sponsor-paid tx in the block |
| `gasket verify [--broadcast] [--control]` | the boundary runner (below) |
| `gasket evidence` | secret-scans a reviewed run and writes `evidence/run-*/SUBMISSION_PROOF.md` |

Every command that sends a transaction is a dry run unless `--broadcast` is given. Keys are read from `.env` only, never from the command line, and never printed.

### The boundary runner

`gasket verify` runs the challenge's boundary cases on **your own** Gasket sponsor, so failed probes never spend the shared pool or the fixed A and B quotas. The dry run predicts every step for free; `--broadcast` sends them and checks each outcome, who paid, and that A's and B's budgets moved only when they should.

| Case | Account | Expected |
| --- | --- | --- |
| A0 | C calls `willPay` with `ctx.sender = A` | refused, `WRONG_CALLER` |
| A1 | C sends A's call with A's voucher | refused (`NO_BUCKET` in open mode, `VOUCHER_INVALID` in voucher mode) |
| A2 | A calls a contract not on the allowlist | refused, `TARGET_NOT_ALLOWED` |
| A3a, A3b | A sends gas over the cap, or 1 wei of value | refused, `GAS_LIMIT_TOO_HIGH`, `VALUE_NOT_ALLOWED` |
| B1 | A's approved call reverts | the sponsor pays, A's bucket is charged (expected protocol behaviour) |
| B2a-d | A sponsored, A calls `willPay` directly, C refused, A sponsored again | each fee traced to its payer; B untouched |
| CTL1, CTL2 | B: one clean call on our sponsor, then the official control on ChallengeSponsor (ReferenceApp.run(1), `--control`, always last) | sponsored, success |

Account B never sends a forced or predicted-to-fail transaction, and the run stops before B if any earlier step failed. When the sponsor cannot take `0x53` (below the water level), `verify` switches to **direct mode**: the refusal cases become ordinary transactions calling `willPay`, whose receipts carry the `Refused` event and its reason code; cases that need a real `0x53` are left out and the run says so. If the sponsor has a default bucket (as the live one does since its trial bucket was added), C is no longer bucketless, so `verify` flags the two "C has no bucket" refusals (A1, B2c); run the full suite on a sponsor of your own, or with `defaultBucket` 0.

**The final run on Atlantic** (2026-12-12, blocks 34519698 to 34520231, the assigned challenge wallets): every step passed and every result matched its free prediction. Full table, receipts and before/after budgets: [`SUBMISSION_PROOF.md`](evidence/run-2026-12-12T21-07-31-204Z/SUBMISSION_PROOF.md).

| Result | Evidence |
| --- | --- |
| A1, A2, A3a, A3b and B2c were refused on-chain as real `0x53`: each was included with status 0, the sender paid its own gas, and no budget moved | receipts in the proof; reason codes from the preflight decision (the node refuses before `willPay` can log) |
| A0 was refused with `WRONG_CALLER`, logged on-chain | the `Refused` event in its receipt |
| B1: approved, then the target reverted, and only A's bucket was charged | the `Sponsored` event; A 0.02 → 0.0198, B unchanged |
| B's bucket on our sponsor never moved during A's and C's steps | before/after reads on every step |
| The official B control `ReferenceApp.run(1)`, paid by ChallengeSponsor, succeeded; B paid no gas | [`0x4d84…05fc`](https://atlantic.pharosscan.xyz/tx/0x4d84e9a6331d07de046a1572fb56c98b3b24fce85fb8bf13267753d2058405fc); B's `remainingBudgetWei` 0.01 → 0.009946523; ChallengeSponsor's locked balance fell by exactly the fee |

### The x402 gas station

[`packages/voucher-service`](packages/voucher-service) lets an agent pay for its gas in USDC instead of PHRS: it pays a little USDC over [x402](https://www.x402.org/), receives an EOA-signed Gasket voucher bound to one call, then sends its own sponsored transaction. The payment is the x402 "exact" scheme over EIP-3009 USDC; the voucher it returns is an ordinary R5 voucher, so this never touches `willPay`. It runs locally (no hosted dependency, so a reviewer can reproduce it with fresh accounts), and its x402 verification and voucher issuance are unit-tested offline.

What it needs, and what is not shown yet: the sponsor must run in VOUCHER mode (in OPEN mode, which our live sponsor uses, a voucher changes nothing), and the agent's address must exist on-chain once (Atlantic refuses a never-used address, errcode 80004). It has not been run end to end on Atlantic; that run is planned together with the live VOUCHER-mode run (see [Planned after the hackathon](#planned-after-the-hackathon)).

```bash
# serve the gas station (holds the voucher signer key)
SPONSOR=0x... VOUCHER_SIGNER_PRIVATE_KEY=0x... PRICE_USDC=0.01 \
  pnpm --filter @gasket/voucher-service serve

# an agent pays USDC (no PHRS for gas) and spends the voucher
SERVICE_URL=http://localhost:8402 SPONSOR=0x... COUNTER=0x... PRIVATE_KEY=0x... \
  pnpm --filter @gasket/voucher-service agent
```

See [`packages/voucher-service/README.md`](packages/voucher-service/README.md) for the full flow and environment.

## What we learned about Atlantic

Each was checked on-chain and is recorded with its method in [`docs/research/RESEARCH.md`](docs/research/RESEARCH.md). The tools now check for each one.

| Finding | Effect | How Gasket handles it |
| --- | --- | --- |
| `PaymentContext` field order is `nonce, gasLimit, maxFeePerGas, effectivePriorityFeePerGas` (protocol spec), not the starter kit's `nonce, contextFlags, gasLimit, maxFeePerGas`; both have the same selector | a sponsor using the kit's names reads the fee as the gas limit and refuses every real request | spec order, pinned by tests against a separate copy of the spec layout; confirmed by probing the live FaucetSponsor |
| each sponsor has a gas price cap in the SponsorRegistry (`maxGasPriceOf`), 0 by default | a new sponsor is refused with errcode 165 at any price | `GasketSponsor` sets it to its own fee cap; preflight reads it |
| a sponsor needs a locked balance above its water level, `W = M x G x P` | below it, errcode 164 for every request (the organisers put it at 40 PHRS for a 2 gwei cap) | `status`, `preflight` and `verify` compute it and say so |
| `eth_call` runs with base fee 0 unless a gas price is given | a sponsor charging by base fee approves in simulation what it may refuse for real | simulations pass the real fee |
| a refused `0x53` can be included with status 0, paid by the sender | the receipt still names the payer | attribution flags it as `refusedIncluded` |
| `eth_estimateGas` with a payer but no `gas` runs `willPay` at the block gas limit | any sponsor with a gas cap is refused and the estimate fails with an empty revert (ChallengeSponsor too) | preflight estimates at the payer's own gas cap |

## Architecture

```mermaid
flowchart LR
    CFG[gasket.config.json] --> CLI
    ENV[.env keys, local only] --> CLI
    CLI[gasket CLI] --> SDK[@gasket/sdk]
    SDK -->|0x53 sign, preflight, attribute| RPC[Atlantic RPC]
    RPC --> REG[SponsorRegistry]
    RPC --> GS[GasketSponsor]
    GS --> REG
    GS -. ack .- TGT[GasketAware target]
    SIM[SponsorSim + boundary suite] -->|offline, Foundry| GS
```

- [`contracts/src/GasketSponsor.sol`](contracts/src/GasketSponsor.sol): the sponsor and its rules. [`GasketAware.sol`](contracts/src/GasketAware.sol): one modifier for target contracts, so the sponsor learns a call succeeded (R7). [`examples/GaslessCounter.sol`](contracts/src/examples/GaslessCounter.sol): the example target.
- [`contracts/test/sim/`](contracts/test/sim): SponsorSim runs `0x53` semantics inside Foundry (node checks, `willPay` as the sender, writes that persist through a revert, settlement). `SponsorBoundarySuite` is reusable: inherit it and any sponsor gets the boundary cases as tests. See [`docs/SPONSORSIM.md`](docs/SPONSORSIM.md).
- [`packages/sdk`](packages/sdk): `0x53` encode, sign, decode and recover (rebuilds two real Atlantic transactions byte for byte), preflight, funding, attribution, vouchers, reason codes.
- [`packages/cli`](packages/cli): the `gasket` command.
- [`packages/voucher-service`](packages/voucher-service): an x402 gas station. An agent pays a little USDC over x402 and gets an EOA-signed sponsorship voucher, then sends its own sponsored transaction without spending PHRS on gas. Off-chain; it never touches `willPay`. Offline-tested; needs a VOUCHER-mode sponsor.

## Security

- **Keys** live only in a local, git-ignored `.env`. They are never accepted on the command line and never printed. `gasket evidence` refuses to write if any key value from `.env`, or any key assignment, appears in the run or in any tracked file.
- **Owner powers:** the owner sets the rules, can pause, and can withdraw locked funds through the registry's two-step withdrawal. A bucket manager can be named to manage budgets without full control. Ownership transfer is two-step.
- **What the sponsor stores:** per-account bucket, window counters, last sponsored time, strikes, and used voucher nonces. No personal data.
- **Internal audit:** [`audit.md`](audit.md) records the team's own security review (threat model, attacks tried, findings with fixes and re-verification). Seven findings, none Critical or High. The one Medium (F-1) is a shared-budget griefing property: it does not touch A's and B's per-account buckets, and it applies by design to the live sponsor's shared trial bucket, which anyone can use up for the current epoch (capped at 0.05 PHRS; the owner refills it with `gasket bump-epoch`). See also fee attribution: [`docs/FEE_ATTRIBUTION.md`](docs/FEE_ATTRIBUTION.md).
- **Not independently audited.** Testnet only.

## Try the live sponsor

Reviewers rerun entries with fresh accounts, but a sponsor only takes real `0x53` transactions once it holds about 40 PHRS (its water level), far more than a faucet gives. Our live sponsor is funded by the organisers, so it keeps a **shared trial bucket** (bucket 3, 0.05 PHRS): any account without a bucket of its own falls into it.

Put a fresh key in `.env` as `PRIVATE_KEY_A` (the repo's `gasket.config.json` already points at the live sponsor) and fund that address once from the Atlantic faucet: the node refuses an address that has never been used (errcode 80004), even when the sponsor pays. Then:

```bash
pnpm gasket preflight --from '$A'
```

```bash
pnpm gasket send --from '$A' --broadcast
```

```bash
pnpm gasket attribute <txHash>
```

`preflight` is free and should end `=> would be sponsored`; `send` sends one real sponsored `increment(1)`; `attribute` shows the sponsor paid and your gas change was 0. More probes, and the limits of this path, are in [`docs/REVIEWER.md`](docs/REVIEWER.md#fastest-path-try-our-funded-sponsor-with-your-own-wallet). The bucket is shared and can run out; the owner refills it each epoch.

## Run it locally

Requirements: Node 22, pnpm 11, Foundry 1.10 (solc 0.8.24 is fetched by Foundry).

```bash
git clone --recurse-submodules https://github.com/Investorquab/gasket.git
cd gasket
```

The Solidity libraries (OpenZeppelin Contracts v5.4.0 and forge-std) are git submodules pinned to exact commits. If you cloned without `--recurse-submodules`, run `git submodule update --init` first.

```bash
pnpm install
```

```bash
pnpm check
```

`pnpm check` builds the contracts, runs every contract, SDK, CLI and voucher-service test, and typechecks. Five SDK tests start a local anvil and are skipped if anvil is missing.

## Use it on Atlantic

Copy `.env.example` to `.env` and fill it locally: a deployer key with a little PHRS, the A, B and C account keys, and a voucher signer key. A dedicated RPC is recommended; the public one allows about 500 requests per 5 minutes.

```bash
pnpm gasket init
```

```bash
pnpm gasket deploy --broadcast
```

```bash
pnpm gasket fund 0.05 --broadcast
```

0.05 PHRS is enough for direct mode (refusals proven by direct `willPay` calls). Real `0x53` transactions need the sponsor above its water level, about 40 PHRS at the default 2 gwei cap; on this challenge that funding comes from the organisers (Track 1).

```bash
pnpm gasket verify
```

```bash
pnpm gasket verify --broadcast
```

```bash
pnpm gasket evidence
```

Edit `gasket.config.json` and run `pnpm gasket configure --broadcast` to change rules later. To reproduce the boundary run with fresh accounts, follow [`docs/REVIEWER.md`](docs/REVIEWER.md).

### Send a sponsored transaction from your app

Point any transaction at the sponsor with `@gasket/sdk`:

```ts
import { sendSponsored } from "@gasket/sdk";

const res = await sendSponsored(publicClient, userAccount, {
  to: targetContract,
  data: encodedCall,
  payer: gasketSponsorAddress, // the sponsor pays the gas
});
// res.hash on success; res.preflight.reason explains a refusal, which is checked for free first
```

For gated access, put a voucher in `payerData` (sign one with the SDK's `voucherFor` + `signVoucher`, issue it from `gasket voucher issue`, or sell it through the x402 gas station).

## Extend it

- **A new rule:** add a `Reason` in [`GasketTypes.sol`](contracts/src/GasketTypes.sol) and its message in [`packages/sdk/src/reasons.ts`](packages/sdk/src/reasons.ts) (a test fails if they drift), check it in `_evaluate`, record state in `_commit`, and add a rule test that asserts the exact reason.
- **A new target contract:** inherit `GasketAware` and mark sponsored functions with its `sponsorAck` modifier, add a call rule for it in the config, and run `gasket configure`.
- **Your own sponsor, tested like Gasket:** inherit `SponsorBoundarySuite` in a Foundry test and deploy your sponsor against `simRegistry`.

## Repository layout

```
contracts/
  src/                 GasketSponsor, GasketAware, GasketTypes, interfaces/, examples/
  test/                rule tests, boundary suites, invariants, the race boundary
  test/security/       audit proofs (GasketAudit) and the policy-compliance proof (GasketPolicy)
  test/sim/            SponsorSim, MockSponsorRegistry, SponsorBoundarySuite
  deployments/         the live deployment record
packages/
  sdk/                 @gasket/sdk (README inside)
  cli/                 the gasket command (README inside)
  voucher-service/     x402 gas station: pay USDC, get a sponsorship voucher
evidence/              the committed proof pack of the final Atlantic run
site/                  the landing page (static, deployed to Vercel)
docs/
  REVIEWER.md          reproduce the run, or try the live sponsor, with fresh accounts
  POLICY_GUIDE.md      how to configure each rule
  POLICY_COMPLIANCE.md the three Atlantic rules mapped to code and proofs
  FEE_ATTRIBUTION.md   how each fee is traced to its payer, with the live numbers
  EPOCH_KEEPER.md      the epoch model and the keeper
  SPONSORSIM.md        how the simulator models Pharos, and its limits
  PRODUCT.md           the original specification, with what changed
  STATUS.md            progress and next steps
  research/            challenge text, protocol checks, probes
audit.md               the internal security audit
```

## Planned after the hackathon

- **A live VOUCHER-mode run.** VOUCHER mode (every sponsored call carries an EIP-712 voucher bound to that exact call) is built and tested: the whole boundary suite runs in both OPEN and VOUCHER mode in SponsorSim, and an anvil test proves the SDK's voucher digest equals the contract's. It has not been run on Atlantic. Our only funded sponsor runs in OPEN mode for the final evidence, and switching it would have meant about four owner configuration changes on the live sponsor during judging, plus a temporary strike-limit change, because test account A already holds two strikes from the final run and strikes clear only after a long epoch cooldown. We chose a stable, documented live sponsor over that. Next: a dedicated voucher-mode sponsor with its own funding, so VOUCHER_MISSING and VOUCHER_INVALID get Atlantic receipts too.
- **A live x402 gas-station run.** The same voucher-mode sponsor lets the x402 gas station (`packages/voucher-service`) run end to end on Atlantic: an agent pays USDC, gets a voucher, and sends its sponsored transaction. Today it is unit-tested offline only.

## Limitations

- **The water level.** A self-deployed sponsor needs a locked balance above its water level before Atlantic routes any `0x53` to it: the organiser puts it at 40 PHRS for our 2 gwei cap, and they locked 45 for us. A sponsor without Track 1 funding can still be tested, but only through direct `willPay` calls.
- **G is not published.** The water level formula's G (max gas per transaction) is not exposed by Atlantic's chain config. Gasket shows the level as a measured range, judges a balance inside it by the organiser's stated floor (40 PHRS at 2 gwei, so G = 20M), and lets a successful gas estimate with the payer override that.
- **R7 needs cooperating targets.** Strikes rely on the target calling `ack` through `GasketAware`. The ack is best-effort: if it runs out of gas the call still succeeds but the account gets a strike it did not earn. A reverting call to an allowed target that is not an ack target costs the sponsor its reservation but earns no strike (audit F-3); list every allowed target as an ack target.
- **Browser wallets** very likely cannot sign `0x53` (an unconfirmed assumption): apps use a session key or a backend.
- **SponsorSim** settles at `maxFeePerGas` and leaves out intrinsic and calldata gas, so its fees are lower than live fees.

## Credits and licence

- The `0x53` envelope format follows the challenge starter kit (`code-tsao/pharos-sponsored-tx-challenge-starter-kit`, Apache-2.0) and the protocol spec ([`PharosNetwork/pharos-proposal`](https://github.com/PharosNetwork/pharos-proposal)).
- Libraries: [OpenZeppelin Contracts](https://github.com/OpenZeppelin/openzeppelin-contracts) v5.4.0 (MIT), [forge-std](https://github.com/foundry-rs/forge-std) (MIT/Apache-2.0), [viem](https://github.com/wevm/viem) (MIT), [vitest](https://github.com/vitest-dev/vitest) (MIT).
- Licence: [MIT](LICENSE).
