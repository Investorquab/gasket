# Gasket: status

**Update this file whenever you finish a step or stop.** The next agent starts here.

Last updated: 2026-12-07 (build day 1 of 7). Deadline: submission closes on challenge day 8 (around 2026-12-14; check the form). Challenge window 2026-12-07 to 2026-12-17.

## Done

| Step | Evidence |
| --- | --- |
| Research: challenge rules, competitors, protocol checks on Atlantic | `docs/research/` (RESEARCH.md has the day-1 spike table) |
| Specification | `docs/PRODUCT.md` |
| Repo setup (Foundry, vendored forge-std + OpenZeppelin 5.4.0, LF line endings, private/ ignored) | commits `03a0c68`, `4d79736` |
| `GasketSponsor` with rules R1-R9, `previewWillPay`, reason codes, funding via the registry | `contracts/src/GasketSponsor.sol` |
| `GasketAware` modifier + `GaslessCounter` example (positive ints succeed, 0 reverts) | `contracts/src/` |
| SponsorSim + MockSponsorRegistry + reusable `SponsorBoundarySuite` | `contracts/test/sim/`, `docs/SPONSORSIM.md` |
| Tests: 18 boundary (open + voucher mode), 40 per-rule + fuzz, 4 invariants. **59 passing** | `forge test` in `contracts/` |

## Next, in order

1. **Root workspace + check script**: `package.json` (pnpm workspace), `pnpm check` = forge build + forge test + TS typecheck + TS tests.
2. **SDK** `packages/sdk` (TypeScript, viem):
   - `encode0x53` / `sign0x53` / `decode0x53`: the 14-field envelope `[chainId, nonce, maxPriorityFeePerGas, maxFeePerGas, gasLimit, to, value, data, accessList, payer, payerData, yParity, r, s]`, type byte `0x53`, signing digest = keccak256(0x53 || rlp(first 11 fields)). Minimal RLP integers (0 -> empty, no leading zero bytes on r/s). Reference: the starter kit's `lib/sponsored_tx.js` (Apache-2.0; cite it). Unit-test against a vector produced by that encoder, and against a real Atlantic tx: `0xbda4b33ba8567899b6599f51f5f7a1d5f100490c0f689e3859ea84fdfbcce2fe` (type 0x53, from `0x6096…cf75`, payer FaucetSponsor).
   - `preflight`: target `eth_call` from the sender; `previewWillPay` on Gasket sponsors, else `eth_call` of `willPay` from the sender; gas = estimate with `payer`/`payerData` + 20%; reservation vs bucket.
   - `attribute(txHash)`: tx type, `gasUsed * effectiveGasPrice`, sender balance delta at block-1 vs block, sponsor `Sponsored`/`Refused` events, bucket before and after.
   - `voucher`: EIP-712 typed data matching `GasketSponsor.VOUCHER_TYPEHASH` (domain name "Gasket", version "1").
   - Reason codes: mirror `contracts/src/GasketTypes.sol` `Reason` exactly (index = code).
3. **CLI** `packages/cli` (`gasket`): `init`, `deploy`, `fund`, `status`, `check-account`, `preflight`, `send`, `voucher issue`, `verify [--broadcast]`, `attribute`, `evidence`. Dry-run by default; `--broadcast` to send. Keys only from `.env`.
4. **Deploy script** `contracts/script/DeployGasket.s.sol` reading a JSON config; deployments written to `contracts/deployments/atlantic.json`.
5. **Live run** (needs the developer's go-ahead and their A/B/C keys in `.env`): deploy own sponsor, fund, boundary A + B (+ C on the micro-pool), Account B control on the official TargetedSponsor `0x78e4F60a08118F57b63f063bAC296cC38a4adA66`. Evidence into `evidence/`.
6. **Docs**: README (with the landing link once one exists), `docs/FEE_ATTRIBUTION.md`, `docs/POLICY_GUIDE.md`, `docs/REVIEWER.md`, `audit.md`, `AI_USAGE.md`, LICENSE (MIT).
7. Optional if time: voucher service (+ x402 mode), agent loop example, static status page, SponsorSim calibration numbers.

## Open questions (ask in the challenge FAQ / Discord, record answers here)

- **Activation:** a confirmed sponsored tx came from a nonce-0 address, so "activated = nonce > 0" (the starter kit's heuristic) may be wrong. How is activation checked?
- **Version:** Atlantic runs v19 since 2026-12-02; the campaign baseline is v18.0. Any sponsorship behaviour change?
- **Refused requests:** are `willPay` writes kept when it returns false and the tx is included? (Gasket is designed to be correct either way.)
- **Gas limit for `willPay`:** is there a cap on gas inside `willPay` during validation? Keep `willPay` lean until known.
- **Micro-pool for bonus C:** address and how to access it (from the organisers).
- **Registry withdrawal:** exact semantics of `withdraw(uint256)` and `claim()` (taken from bytecode selectors; the mock models a request-then-claim flow).
- Multiple submissions per person allowed?
- `evm_version`: cancun assumed; confirm on the first deploy (a PUSH0/MCOPY failure would show at deploy).

## Known limitations of the current code

- R7 (revert strikes) needs a target that uses `GasketAware`; other targets run without it (documented).
- A sender calling `willPay` directly uses only their own bucket and can only strike themselves (tested in `test_R7_directWillPay_onlyHurtsTheCaller`). This is expected behaviour, not a bug.
- SponsorSim fees are lower than live fees (see `docs/SPONSORSIM.md`).
