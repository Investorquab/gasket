# Atlantic sponsor-policy compliance

Gasket's `willPay` is written to satisfy the published Atlantic sponsor policy, so the sponsor can be funded on Track 1 and accepted by the node. The policy is the organiser's own, in the starter kit (`code-tsao/pharos-sponsored-tx-challenge-starter-kit`):

- `docs/SPONSOR_POLICY_NOTES.md`: "Stay deterministic. Don't read `block.timestamp`, `block.number`, or `blockhash`, and don't make external calls." Shared globals "serialize all payer transactions"; use per-sender mappings or bucketed counters.
- `skills/pharos-sponsored-tx/SKILL.md`, checklist: "`willPay` doesn't read `block.number`, `block.timestamp` or `blockhash`, and makes no external calls." "Never store 'last sponsored time/block/sender' style globals in `willPay`."

Each rule, where it lives in the code, and how it is proven.

## 1. No external calls in `willPay`

**Code.** The validation path (`willPay` to `_evaluate`, `_checkVoucher`, `_checkMerkle`, `_commit`) makes no external call:
- Voucher and Merkle `payerData` decode inline with `abi.decode` (no `this.` self-calls).
- Voucher signatures verify with `ECDSA.tryRecover` (EOA only); the ERC-1271 `SignatureChecker` path, which does a `staticcall`, was removed.
- The `registry.lockedBalanceOf` balance floor moved out of `_evaluate` into `previewWillPay`, which is a `view` the node never calls. The node enforces its own water level.

**Proof.**
- `test/security/GasketPolicy.t.sol::test_willPay_makesNoRegistryCall_duringValidation`: deploys against a registry whose every balance read reverts, and `willPay` still approves and commits. `previewWillPay`, off the node path, does read the registry and so reverts.
- `test/GasketRules.t.sol::test_R5_contractSigner_notAccepted_eoaOnly`: a contract (ERC-1271) signer is refused, since the signature must recover to the signer as an EOA.

## 2. No block-clock reads in `willPay`

**Code.** Budget periods, rate windows, cooldowns, strike cool-off and voucher expiry all key off an owner-bumped `currentEpoch` (advanced by `bumpEpoch` / `setEpoch`). `willPay` reads no `block.timestamp`, `block.number` or `blockhash`.

**Proof.**
- `forge lint src/` reports no `block-timestamp` finding (the suppression was removed, so the linter actively checks it).
- `test/security/GasketPolicy.t.sol::test_periods_advanceByEpoch_notBlockClock`: a year of simulated wall-clock time never rolls a budget; only an owner epoch bump does.

## 3. No shared hot storage slot

**Code.** The R8 circuit breaker is sharded across 8 per-sender buckets (`globalSpentShard` / `globalPeriodShard`, keyed by `sender % 8`, each allowing `globalCapPerPeriod / 8`). A payer's concurrent transactions in different shards never write the same slot. All other writes are already per-sender (`accounts[ctx.sender]`) or per-bucket.

**Proof.**
- `test/GasketRace.t.sol`: the last-1-slot race, scoped to a single shard, shows exactly the shard's slots win, every other racer is refused `GLOBAL_CAP`, and the shard counter never passes its cap.

## Other policy points

- **Determinism.** With no clock reads and no external calls, `willPay` returns the same decision for a given context and contract state between mempool admission and block execution.
- **Writes persist only on `true`.** Gasket computes every refusal from state written on approval, so it behaves the same whether or not Pharos keeps the writes of a refused request (see the `GasketSponsor` header note and `GasketInvariant`).

## Reproduce

```bash
cd contracts
forge lint src/      # no block-timestamp finding
forge test           # 75 tests, incl. test/security/GasketPolicy.t.sol and test/GasketRace.t.sol
```
