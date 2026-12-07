# Gasket

**Leak-proof gas sponsorship for Pharos.** Gasket lets an app pay its users' gas on Pharos without leaking its budget: composable `willPay` rules, an offline simulator that tests them before they cost real quota, and tooling that proves them live on Atlantic.

Built for the **Build Gasless on Pharos** developer challenge (Track 1, Custom willPay Policy Contract) on Pharos Atlantic testnet (chain `688689`).

> Status: in active development. Contracts, simulator, SDK and CLI are built and tested offline; the live Atlantic run and its evidence are next. See [`docs/STATUS.md`](docs/STATUS.md). Landing page: not published yet.

## Why

On Pharos a sponsor contract decides, in `willPay`, whether to pay for each transaction. Three facts make that easy to get wrong:

1. An approved call that reverts still costs the sponsor and still uses quota.
2. The sponsor reserves `gasLimit * maxFeePerGas` up front, so an inflated gas limit locks budget.
3. Testing on the live network spends real, fixed quota.

Gasket gives you rules that are already tested, a way to test new ones for free, and one command that proves them live.

## What's inside

| Part | What it does |
| --- | --- |
| [`GasketSponsor`](contracts/src/GasketSponsor.sol) | A sponsor with rules R1-R9: call allowlist, gas and fee caps, per-account budget buckets, rate limit and cooldown, EIP-712 vouchers bound to the exact call, Merkle allowlist, **revert strikes**, circuit breaker on the locked balance, owner controls. `previewWillPay` answers for free; every refusal has a reason code. |
| [`GasketAware`](contracts/src/GasketAware.sol) | One modifier for target contracts. It lets the sponsor detect, with no off-chain trust, that a sponsored call reverted, and stop paying for an account that keeps doing it. |
| [SponsorSim](contracts/test/sim/SponsorSim.sol) + [`SponsorBoundarySuite`](contracts/test/sim/SponsorBoundarySuite.sol) | Runs Pharos sponsored transactions inside Foundry. Inherit the suite and any sponsor gets the challenge's boundary cases as tests. See [`docs/SPONSORSIM.md`](docs/SPONSORSIM.md). |
| [`@gasket/sdk`](packages/sdk) | Encode, sign and decode `0x53` transactions (verified byte for byte against real Atlantic transactions), preflight a call for free, attribute who paid a fee, sign vouchers. |
| [`gasket` CLI](packages/cli) | `deploy`, `fund`, `status`, `check-account`, `preflight`, `send`, `voucher`, `attribute`. Dry run unless `--broadcast`. |

## How a sponsored call is checked

```mermaid
flowchart LR
    U[Sender signs 0x53] --> P[Protocol calls willPay as the sender]
    P --> R1[R1 allowed call?] --> R2[R2 gas and fee caps] --> R7[R7 strikes] --> R4[R4 rate limit]
    R4 --> R5[R5 voucher / R6 allowlist] --> R3[R3 budget bucket] --> R8[R8 circuit breaker]
    R8 -->|all pass| OK[approve: reserve gasLimit x maxFee]
    R1 & R2 & R7 & R4 & R5 & R3 & R8 -->|first refusal| NO[refuse with a reason code]
    OK --> T[target runs; GasketAware acks on success]
```

## Run it

```bash
pnpm install
pnpm check     # contracts (60 tests), SDK (13), CLI (3)
```

Live use (Atlantic):

```bash
cp .env.example .env            # fill in keys locally; never commit them
pnpm gasket init                # writes gasket.config.json
pnpm gasket deploy              # dry run; add --broadcast to deploy
pnpm gasket fund 0.05 --broadcast
pnpm gasket preflight --from '$A'
pnpm gasket send 1 --from '$A' --broadcast
pnpm gasket attribute <txHash>
```

## Repository layout

```
contracts/   Foundry: src/ (GasketSponsor, GasketAware, examples), test/ (rules, boundary, invariants), test/sim/ (SponsorSim)
packages/    sdk/ (TypeScript, viem), cli/ (gasket)
docs/        PRODUCT.md (spec), STATUS.md (progress), SPONSORSIM.md, research/
```

## Security notes

- Keys are read from a local `.env` only, never from the command line, and never printed.
- Not independently audited. Testnet only for now.

## Licence

MIT. Format reference for the `0x53` envelope: the challenge starter kit (`lib/sponsored_tx.js`, Apache-2.0).
