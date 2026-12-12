# Policy guide: configuring a Gasket sponsor

Every rule lives in one file, `gasket.config.json`. `gasket deploy --broadcast` applies it to a new sponsor; after that, edit the file and run `gasket configure` to see the plan, then `gasket configure --broadcast` to apply it. Configure reads the live value of each setting, sends a transaction only where it differs, and revokes anything you removed from the file (it keeps the last applied state in `contracts/deployments/<chainId>.json`).

Every rule is off or permissive until you set it. The contract checks the rules in this order and refuses at the first one that fails, with that rule's reason code:

```
R9 pause -> caller is the sender -> chain -> one call -> R1 allowlist -> R2 caps -> R7 strikes
  -> R4 cooldown and rate -> R5 voucher or R6 Merkle -> R3 bucket -> R8 circuit breaker -> approve
```

Before any of that, the Pharos node itself checks two things about the sponsor (see [Funding](#funding-the-sponsor) below).

## An example

```json
{
  "policy": {
    "periodSeconds": 86400,
    "maxGasLimit": 300000,
    "maxFeePerGasGwei": "2",
    "maxCallsPerWindow": 20,
    "windowSeconds": 3600,
    "cooldownSeconds": 10,
    "maxStrikes": 3,
    "strikeCooldown": 3600,
    "globalCapPerPeriodPhrs": "1",
    "minLockedBalancePhrs": "0"
  },
  "callRules": [
    { "target": "counter", "signature": "increment(uint256)" },
    { "target": "0x1111111111111111111111111111111111111111", "signature": "deposit()", "allowValue": true, "maxGasLimit": 120000 }
  ],
  "buckets": [
    { "id": 1, "budgetPhrs": "0.02", "accounts": ["$A"] },
    { "id": 2, "budgetPhrs": "0.02", "accounts": ["$B"] }
  ],
  "defaultBucket": 0,
  "accessMode": "OPEN",
  "ackTargets": ["counter"]
}
```

`"counter"` means the example target deployed with the sponsor; `"$A"` means the address of the key `PRIVATE_KEY_A` in `.env`. Anywhere else, use a full address.

## R1: which calls you pay for

`callRules` lists each contract and function the sponsor pays for. Anything not listed is refused with `TARGET_NOT_ALLOWED`.

| Field | Meaning |
| --- | --- |
| `target` | the contract address |
| `signature` | the function, for example `increment(uint256)`; the sponsor matches its 4-byte selector |
| `allowValue` | `true` to allow calls that send native PHRS; otherwise any value is refused with `VALUE_NOT_ALLOWED` |
| `maxGasLimit` | a tighter gas cap for this function only (0 or absent: the global cap applies) |
| `allowed` | `false` switches the rule off without deleting it; deleting it does the same on the next configure |

Keep the list as short as your app needs. A sponsor that pays for any call on a token contract pays for `approve` and `transfer` too.

## R2: gas and fee caps

| Field | Meaning |
| --- | --- |
| `policy.maxGasLimit` | the highest `gasLimit` a sponsored transaction may carry |
| `policy.maxFeePerGasGwei` | the highest `maxFeePerGas`; also written to the SponsorRegistry as this sponsor's gas price cap |

The sponsor reserves `gasLimit x maxFeePerGas` from the sender's bucket when it approves, so a loose gas cap lets one call lock a large part of a budget.

Measured on Atlantic (2026-12-08): `increment(uint256)` through the sponsor estimates at about 178,000 gas, 214,000 with the usual 20% headroom. A 200,000 cap refused honest calls; 300,000 leaves room. Sponsored transactions pay the base fee, 1 gwei.

**Keep `maxFeePerGasGwei` low: 2 gwei is the default and what the organisers recommend.** It is also the registry cap, and the node's water level grows with it (next section): a 20 gwei cap needs ten times the locked funds of a 2 gwei cap. 2 gwei is twice the base fee, which leaves headroom if the base fee rises without raising the water level much.

## Funding the sponsor

Two node checks run before `willPay` is ever called. If either fails, every request is refused, whatever the rules say.

| Check | Rule | Refusal |
| --- | --- | --- |
| gas price cap | the transaction's `maxFeePerGas` must be at or below `maxGasPriceOf(sponsor)` in the SponsorRegistry | errcode 165, `TX_SPONSOR_GASPRICE_TOO_HIGH` |
| water level | the locked balance must be at least `W = M x G x P` (M = max transactions per block, 1,000 on Atlantic; G = max gas per transaction; P = the gas price cap), and no withdrawal may be pending | errcode 164, `TX_SPONSOR_BELOW_WATER_LEVEL` |

Atlantic does not publish G. Our measurements put it between 10.8 million and 50 million, so at the default 2 gwei cap **the water level is between about 21.6 and 100 PHRS**. The organisers have stated the floor for a 2 gwei cap: **40 PHRS** (so G = 20 million), and they locked 45 for our sponsor. `gasket status` and `gasket preflight` compute the range and judge a balance inside it by that figure; a successful gas estimate with the sponsor proves it is above. See [`research/RESEARCH.md`](research/RESEARCH.md) for the measurements.

```bash
pnpm gasket fund 45 --broadcast
```

```bash
pnpm gasket status
```

Withdrawing is two steps: `requestWithdraw(amount)` on the sponsor (owner only), then `claimWithdraw(to)` after the unlock block. While a withdrawal is pending the sponsor is not eligible.

## R3: budgets (buckets)

A bucket is a budget per period, shared by the accounts assigned to it. Every approval charges its reservation (`gasLimit x maxFeePerGas`) to the sender's bucket; budgets reset when the period rolls over.

| Field | Meaning |
| --- | --- |
| `buckets[].id` | a number from 1 |
| `buckets[].budgetPhrs` | budget per period, in PHRS |
| `buckets[].accounts` | the accounts that draw from it |
| `policy.periodSeconds` | kept for config compatibility; the active period is the owner-bumped **epoch** (advance it with `bumpEpoch`), because `willPay` reads no block clock |
| `defaultBucket` | the bucket for accounts not listed anywhere; **0 means strangers get nothing** (`NO_BUCKET`). A non-zero default is a shared pool for everyone else: our live sponsor uses one as a capped trial bucket for reviewers, and it carries audit finding F-1 (anyone can use it up for the epoch) |

When a bucket cannot cover the next reservation the sponsor refuses with `BUCKET_EMPTY`. One bucket per user isolates users from each other; one bucket for a group lets them share. An account can only ever spend its own bucket: another account, or the account itself calling `willPay` directly, cannot reach someone else's.

A bucket manager (`setBucketManager`, owner only) can set budgets and members without owning the sponsor, for example a backend that adds users as they sign up.

## R4: cooldown and rate limit

`willPay` must be deterministic, so it reads no clock: cooldowns and windows are counted in **epochs**, not seconds. The owner advances the epoch with `gasket bump-epoch` (or a keeper on a schedule; see [`docs/EPOCH_KEEPER.md`](EPOCH_KEEPER.md)). The config field names keep their `Seconds` suffix for ABI compatibility; their unit is epochs.

| Field | Meaning |
| --- | --- |
| `policy.cooldownSeconds` | minimum epochs between two sponsored calls from one account (`COOLDOWN`) |
| `policy.maxCallsPerWindow`, `policy.windowSeconds` | at most this many sponsored calls per account per window of epochs (`RATE_LIMITED`); 0 turns it off |

## R5: vouchers (your server says yes, call by call)

Set `"accessMode": "VOUCHER"` and put the signer's key in `.env` as `VOUCHER_SIGNER_PRIVATE_KEY`; configure sets the signer before switching the mode, so there is no moment where everyone is refused. From then on every sponsored call must carry a voucher in `payerData`: an EIP-712 message signed by your signer that names

- the sender, the target, the function selector and the hash of the exact calldata (or zero for any calldata),
- the most gas and the highest fee it may use,
- an expiry epoch and a one-time nonce.

The sender's own signature covers `payerData`, so a voucher cannot be moved to another sender or another call. Refusals: `VOUCHER_MISSING`, `VOUCHER_INVALID` (wrong signer, sender, call, or limits), `VOUCHER_EXPIRED`, `VOUCHER_USED`. The signer must be an **EOA**: `willPay` makes no external calls, so ERC-1271 contract-wallet signatures are not supported (the signature must recover to the signer address). The signer or the owner can revoke a voucher before it is used with `revokeVoucher(nonce)`.

```bash
pnpm gasket voucher issue 1 --for '$A' --to counter --sig "increment(uint256)"
```

This is the on-chain half of a "sponsorship webhook": your server decides, signs, and hands the voucher to the app before the user signs.

## R6: Merkle allowlist

Set `"accessMode": "MERKLE"` and `"merkleRoot"` to the root of a tree whose leaves are the allowed addresses, hashed as `keccak256(bytes.concat(keccak256(abi.encode(address))))` (the format of OpenZeppelin's `StandardMerkleTree` with `["address"]`). Each sponsored call carries its proof in `payerData` as `abi.encode(bytes32[])`; the SDK's `encodeMerkleProof` builds it. Addresses without a valid proof are refused with `NOT_ON_ALLOWLIST`.

## R7: revert strikes

On Pharos the sponsor pays even when an approved call reverts. Strikes stop paying for accounts whose calls keep failing.

| Field | Meaning |
| --- | --- |
| `policy.maxStrikes` | after this many unacknowledged approvals, the account is refused with `STRIKED_OUT` (0 turns strikes off) |
| `policy.strikeCooldown` | how many **epochs** a struck-out account waits before its strikes reset (the epoch only moves when the owner or a keeper bumps it, see [`EPOCH_KEEPER.md`](EPOCH_KEEPER.md)) |
| `ackTargets` | the target contracts allowed to acknowledge success |

How it works: a target contract inherits `GasketAware` and marks its sponsored functions with the `sponsorAck` modifier. When such a call succeeds, the target tells the sponsor; when it reverts, the acknowledgement never happens and the account's next request counts a strike. Targets that are not GasketAware still work, but calls to them never earn or clear strikes. A direct `willPay` call by the account (approved, but with no target call after it) also counts, because nothing acknowledges it.

## R8: circuit breaker

| Field | Meaning |
| --- | --- |
| `policy.globalCapPerPeriodPhrs` | total reservations per period before `GLOBAL_CAP`; split across 8 per-sender shards (each allows cap/8) so no single hot storage slot serializes transactions; "0" turns it off |
| `policy.minLockedBalancePhrs` | `previewWillPay` / preflight surface `LOW_BALANCE` if approving would leave less than this locked; the check is off the `willPay` validation path (which makes no external calls), and the node independently enforces its own water level |

`LOW_BALANCE` also fires when the locked balance cannot cover the reservation itself, even with a floor of 0.

## R9: pause

`setPaused(true)` (owner only) refuses everything with `PAUSED` until it is unpaused.

## Checking a configuration before it costs anything

```bash
pnpm gasket configure
```

```bash
pnpm gasket preflight 1 --from '$A'
```

```bash
pnpm gasket verify
```

`configure` shows what would change; `preflight` shows, for one call, every check from the node's funding rules to the sponsor's answer and the reason; the `verify` dry run predicts every boundary case. None of them sends a transaction.
