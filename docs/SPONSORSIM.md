# SponsorSim: how it models Pharos, and where it differs

SponsorSim (`contracts/test/sim/SponsorSim.sol`) runs a Pharos sponsored transaction (type `0x53`) inside a Foundry test, so a sponsor policy can be tested without spending live quota.

## What it reproduces

| Pharos behaviour | Source | How SponsorSim does it |
| --- | --- | --- |
| `willPay` is called before the target, as the sender | on-chain check: FaucetSponsor approves only from `ctx.sender` | `vm.prank(sender, sender)` then `willPay(ctx)` |
| If `willPay` returns false or reverts, the target never runs and the sponsor pays nothing | starter kit, challenge page | the target call is skipped; result `approved = false` |
| Writes inside `willPay` survive a target revert | starter kit "Pinned Protocol Rules" | `willPay` and the target are separate calls, so a target revert cannot undo `willPay` |
| The sponsor pays for gas used, success or revert | starter kit | `MockSponsorRegistry.settle(sponsor, gasUsed * maxFeePerGas)` after every approved call |
| A sender can call `willPay` directly in a normal transaction | follows from the caller check | `directWillPay(t)`: same rules, sponsor pays nothing |
| The context has 8 fields with one call | starter kit encoder (14-field envelope) | `buildContext(t)` |

## Known simplifications

- **Gas used** is measured around the target call inside the EVM. It leaves out the 21,000 intrinsic gas, calldata gas and `willPay`'s own cost (about 5.3k on Atlantic). Fees in the simulator are therefore lower than live fees; reservations (`gasLimit * maxFeePerGas`) are exact.
- **Effective gas price** is `maxFeePerGas`. On Atlantic it is the block's effective price, usually lower.
- **Same-block ordering** is the order of calls in the test. Two "concurrent" requests run one after the other, which is what the protocol does inside a block.
- **Rejected-but-included transactions** may charge the sender on Atlantic. SponsorSim records the rejection but does not charge the sender (`rejectedSenderFee` is a placeholder for that).
- **Fields:** the context follows the protocol spec's order (`nonce, gasLimit, maxFeePerGas, maxPriorityFeePerGas`), checked against the live FaucetSponsor (RESEARCH.md). The simulator settles at `maxFeePerGas`, not `min(maxFeePerGas, baseFee + maxPriorityFeePerGas)`.

## Using it for your own sponsor

1. Inherit `SponsorBoundarySuite` (it inherits `SponsorSim`).
2. Implement the hooks: deploy your sponsor against `simRegistry`, define a good call, a reverting call, the gas cap, how to read remaining quota, and optionally how to set up a shared last slot.
3. `forge test`. You get the challenge's boundary cases A1-A3, B1, B2, the Account B control and the concurrency case C.

See `contracts/test/GasketBoundary.t.sol` for a complete example (Gasket in open and voucher mode).

## Calibration (to do)

After the live run, compare SponsorSim's predictions (approved or refused, reason, reservation) with the live receipts and publish the match rate in `evidence/`. See `docs/STATUS.md`.

## Node check: the payer's gas price cap (added 2026-12-08)

`sponsoredTx` first compares `maxFeePerGas` with `simRegistry.maxGasPriceOf(payer)`. Above it, the transaction is refused before `willPay` runs (`SimResult.nodeRejected`), as Atlantic does with `TX_SPONSOR_GASPRICE_TOO_HIGH`. That the check runs before `willPay` is an assumption from the live error ordering (see `docs/research/RESEARCH.md`). A sponsor must set its cap with `registry.setMaxGasPrice`; `GasketSponsor` keeps it equal to `config.maxFeePerGas`.
