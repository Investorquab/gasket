# Fee attribution

Who paid for each transaction, proven one transaction at a time. The challenge is explicit that a change in
the shared vault balance alone is not enough. So Gasket never attributes a fee from the vault balance. It uses
the transaction type, the receipt, the sender's balance change, the payer's locked balance in the
SponsorRegistry, and the sponsor's own events, and it reconciles the two sides against each other.

This is what `gasket attribute <txHash>` reports, and what `gasket evidence` writes into every run's
`SUBMISSION_PROOF.md`. The solver functions (`solveSenderGas`, `reconcilePayer`) are pure and unit tested in
`packages/sdk/test/attribute.test.ts`; the attribution reader is `packages/sdk/src/attribute.ts`.

## The two numbers

A Pharos sponsored transaction has two different amounts, and they are not equal:

- **Reservation (upfront):** `gasLimit * maxFeePerGas`. The node locks this against the sponsor before the
  call runs. It is what Gasket's budget rules (R3 buckets, R8 global cap) count, because it is what is at risk.
- **Settlement (final):** `gasUsed * effectiveGasPrice`. This is what the sponsor actually pays once the block
  is built. It is read from the receipt and is always less than or equal to the reservation.

Attribution is about the settlement: the real wei that left a real account.

## The sender side: did the sender pay gas or not?

For a sponsored (`0x53`) transaction the sender should pay nothing for gas. We prove it from balances, not from
the transaction type alone.

1. Read the sender's balance at the end of block `n-1` and the end of block `n` (the tx's block).
2. The drop over the block is the sender's total cost there, which can include the sender's **other**
   transactions in the same block. `solveSenderGas` subtracts those. Each other sponsored tx could have been
   paid by either side, so every assignment is tried; an answer is kept only when it is `0` (sponsor paid) or
   exactly this tx's fee (sender paid). If more than one assignment fits with different answers, the result is
   ambiguous and nothing is claimed.
3. The outcome: `senderGasDelta = 0` means the sponsor paid; `senderGasDelta = fee` means the sender paid.

Edge cases the reader flags rather than guesses: the sender also receiving value in the block; an RPC that does
not serve historical balances; a balance change that matches neither 0 nor the fee.

## The payer side: does the locked balance drop by exactly the right amount?

The sender side says the sponsor paid. The payer side proves how much, from the sponsor's locked balance:

1. Read the payer's `lockedBalanceOf` in the SponsorRegistry at block `n-1` and block `n`. The difference is
   the `drop`.
2. List every `0x53` in block `n` that names this payer, and decide for each whether the sponsor paid it (its
   sender's balance did not move for gas) or the sender did.
3. `reconcilePayer` checks that `drop` equals the sum of the fees of the txs the sponsor paid. If any tx in the
   set cannot be decided, the result is left undecided rather than forced.

When `drop == sponsorPaidTotal`, the two independent sides agree to the wei: the sender's balance says "paid
nothing", and the sponsor's locked balance fell by exactly the settled fees and no more.

## Included refusals

Atlantic can include a `0x53` that the sponsor refused (or whose payer was ineligible) with status `0`, and
charge the **sender** for it. The receipt still names the payer, so the type and payer fields alone would
mislabel it. Gasket catches this: such a tx shows `senderGasDelta = fee` and status reverted, and is reported
as `paidBy = "sender"` with `refusedIncluded = true`. It is called out, never counted as sponsor spend.

## Worked example (real Atlantic transaction)

Transaction [`0xbda4b33ba8567899b6599f51f5f7a1d5f100490c0f689e3859ea84fdfbcce2fe`](https://atlantic.pharosscan.xyz/tx/0xbda4b33ba8567899b6599f51f5f7a1d5f100490c0f689e3859ea84fdfbcce2fe),
a sponsored call on the official FaucetSponsor. The raw transaction and receipt are committed at
`packages/sdk/test/fixtures/atlantic-0x53.json` (recorded 2026-12-07 with `eth_getTransactionByHash` and
`eth_getTransactionReceipt`).

| Field | Value |
| --- | --- |
| Type | `0x53` (sponsored), status `0x1` (success) |
| Block | 34,084,710 (`0x2081766`), transaction index 0 |
| Sender (`from`) | `0x6096...cf75` |
| Payer (sponsor) | `0x0873e89858d3b08da1b7bd63a8846a12ffdb1356` (FaucetSponsor) |
| Target / call | `0xd06d...f32d`, selector `0xa0712d68` (`mint(uint256)`), argument `1` |
| `gasLimit` x `maxFeePerGas` | 150,000 x 1 gwei = **0.00015 PHRS reserved** |
| `gasUsed` x `effectiveGasPrice` | 83,316 x 1 gwei = **0.000083316 PHRS settled** |
| Value | 0 |

Reading it:

- **Sender side.** The sender's balance over the block changes by `0` for gas (nonce 0, value 0, no other txs
  of theirs in the block). `senderGasDelta = 0`, so `paidBy = "sponsor"`: the sender paid no gas.
- **Payer side.** The FaucetSponsor's locked balance falls by the settled fee. This tx's contribution to the
  drop is exactly **0.000083316 PHRS** (`gasUsed * effectiveGasPrice`), and the sender-side result marks it
  `sponsorPaid = true`, so it enters `sponsorPaidTotal`. The live `gasket attribute` run reconciled the
  FaucetSponsor's locked-balance drop against its sponsor-paid txs in this block to the wei.
- **Two amounts.** The sponsor reserved 0.00015 PHRS but settled 0.000083316 PHRS. Attribution uses the
  settled figure, from the receipt, not the reservation and not the vault balance.

## The live A, B and C run

The final run on 2026-12-12 (`gasket verify --broadcast --control`, then `gasket evidence`) is committed as
[`evidence/run-2026-12-12T21-07-31-204Z/SUBMISSION_PROOF.md`](../evidence/run-2026-12-12T21-07-31-204Z/SUBMISSION_PROOF.md).
For each step it shows the receipt, the fee, who paid, the sender's balance change from gas, the sponsor events
(`Sponsored`, `Refused`, `Struck`, `Acknowledged`), the A and B bucket budgets before and after, and the payer's
locked balance before and after the block, reconciled against the sponsor-paid fees.

| Result | Value |
| --- | --- |
| Sponsored transactions on our sponsor (B1, B2a, B2d, CTL1) | each reconciled to the wei: the locked balance fell by exactly the settled fee, and the sender's gas change was 0 |
| Refused transactions (A1, A2, A3a, A3b, B2c) | included with status 0, paid by the sender; our sponsor's locked balance did not move (drop 0) |
| Our sponsor over the whole run | 45 to 44.999604885 PHRS |
| The official B control (CTL2, ChallengeSponsor) | fee 0.000034266 PHRS, ChallengeSponsor's locked balance fell by exactly that |

Account B's quotas are read before and after every step. B's bucket on our sponsor moved only at CTL1, B's own
clean call (0.02 to 0.01982396). B's `remainingBudgetWei` on ChallengeSponsor moved only at CTL2, the official
control (0.01 to 0.009946523). That, not the shared vault balance, is the evidence that B's quota stayed intact.

## What this does not claim

- When a block contains several sponsored txs from the same sender and more than one payer assignment fits, the
  sender side reports the tx as ambiguous rather than guess.
- The public Atlantic RPC does not always serve historical state. When `lockedBalanceOf` at block `n-1` cannot
  be read, the payer reconciliation is skipped and said to be skipped; the sender side and the events still
  stand. The final evidence run used a dedicated Alchemy RPC, and the reconciliation was available for every step.
- A `maxPriorityFeePerGas` above zero would change the settled price. Gasket's own 0x53 txs send tip 0 and
  `maxFeePerGas` at the base fee, as real Atlantic 0x53 txs do, so `effectiveGasPrice` equals the base fee.
