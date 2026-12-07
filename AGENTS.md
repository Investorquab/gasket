# Working on Gasket (read this first, any agent or model)

Gasket is a Track 1 entry for the **Build Gasless on Pharos** developer challenge (Pharos Atlantic testnet, chain 688689, 7-17 Dec 2026): composable `willPay` sponsor rules, an offline simulator (SponsorSim), and tooling that proves the rules live.

## Where things are

| You want | Read |
| --- | --- |
| **What is done, what is next, what is blocked** | [`docs/STATUS.md`](docs/STATUS.md): update it whenever you finish or stop |
| What Gasket is and every planned feature and flow | [`docs/PRODUCT.md`](docs/PRODUCT.md): the specification |
| Why the design is the way it is (challenge text, competitors, protocol facts checked on-chain) | [`docs/research/`](docs/research/) |
| How the simulator models Pharos, and its limits | [`docs/SPONSORSIM.md`](docs/SPONSORSIM.md) |
| The contracts | `contracts/src/` (`GasketSponsor.sol` is the core) |
| The tests | `contracts/test/` (`sim/` holds the reusable SponsorSim and boundary suite) |

## Commands

```bash
cd contracts
forge build
forge test            # all tests: boundary suite, per-rule tests, fuzz, invariants
forge test -vvv --match-test <name>
```

Toolchain used so far: Foundry 1.10, solc 0.8.24 (evm cancun), Node 22, pnpm 11.

## Rules for working here

1. **Update `docs/STATUS.md` before you stop**, even mid-task: what you did, what is half-done, the exact next step.
2. **Tests before commits.** `forge test` must be green before every commit. Add a test with every behaviour change; rule tests assert the exact `Reason` code.
3. **One idea per commit**, imperative subject, the why in the body. End commit messages with the co-author line the session requires; never put a model name elsewhere in the repo (AI use is described only in `AI_USAGE.md`).
4. **Secrets never enter the repo.** Keys only in a local `.env` (git-ignored); never print them, never pass them on the command line. `private/` is git-ignored and holds anything personal.
5. **Facts need sources.** Anything about Pharos behaviour must point to `docs/research/RESEARCH.md` (day-1 checks) or a new, recorded check. Label guesses as assumptions.
6. **Never push, deploy or send a live transaction without the developer's explicit yes.** Live tests spend fixed, non-refundable challenge quota: Account B is reserved for the clean control transaction and must not be used for probes.
7. Writing style: plain words, short sentences, no em dashes (the developer's preference).

## Protocol facts you will need (verified 2026-12-07, see docs/research/RESEARCH.md)

- `willPay(PaymentContext)` selector `0x1e0cf379`, 8 fields; called **as the sender** during 0x53 validation.
- Writes in `willPay` persist if the target reverts; an approved-then-reverted call still charges the sponsor.
- Reservation = `gasLimit * maxFeePerGas`; settlement = `gasUsed * effectiveGasPrice`.
- `SponsorRegistry` `0x6971878d08a820dcd2ac83a879752788ade4f6c5`; `lockFor` is permissionless.
- Free approval preflight: `eth_call` of `willPay` from the sender. `eth_estimateGas` does not predict approval.
- Public RPC `https://atlantic.dplabs-internal.com`: `eth_getLogs` max 1,000 blocks, no `debug_*`, 500 req / 5 min.
