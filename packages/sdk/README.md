# @gasket/sdk

TypeScript helpers for Pharos sponsored transactions (type `0x53`) and the Gasket sponsor: build and sign a `0x53`, check it for free before signing, send it, and work out afterwards who paid. Built on [viem](https://github.com/wevm/viem).

Part of [Gasket](../../README.md). Landing page: https://gasket-demo.vercel.app

## What is in it

| Area | Exports | What it does |
| --- | --- | --- |
| `0x53` envelope | `serialize0x53`, `sign0x53`, `decode0x53`, `recoverSender`, `signingDigest` | encode, sign, decode and recover a sponsored transaction. Rebuilds two real Atlantic transactions byte for byte (`test/fixtures/atlantic-0x53.json`) |
| Preflight | `preflight`, `payerGasCap`, `callAtFee`, `buildContext` | free checks before signing: that the sender exists on-chain, the target call, gas sized with the payer, the payer's registry gas price cap, its water level, the sponsor's decision and the sender's budget |
| Send | `sendSponsored` | preflight, sign locally, broadcast; refuses to send what preflight says would fail unless `force` is set |
| Attribution | `attribute`, `solveSenderGas`, `reconcilePayer` | for one transaction: who paid, the sender's gas with other transactions in the block solved out, and the payer's locked balance reconciled against every sponsor-paid `0x53` naming it |
| Funding | `sponsorFunding`, `readMaxBlockTxs`, `G_BOUNDS`, `G_STATED` | the water level `W = M x G x P` and a verdict (`eligible`, `below-water-level`, `withdrawal-pending`, ...) |
| Vouchers | `voucherFor`, `signVoucher`, `voucherDigest`, `encodeVoucherPayerData`, `encodeMerkleProof` | build an EIP-712 voucher bound to one call and turn it into `payerData` |
| Reason codes | `REASONS`, `reasonOf`, `nodeMessage` | Gasket's refusal codes and the node's errcodes in plain words |
| Constants and ABIs | `ATLANTIC`, `pharosAtlantic`, `gasketAbi`, `sponsorAbi`, `registryAbi` | Atlantic addresses, a viem chain, contract ABIs |

## Send a sponsored transaction

```ts
import { createPublicClient, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { pharosAtlantic, sendSponsored } from "@gasket/sdk";

const publicClient = createPublicClient({ chain: pharosAtlantic, transport: http() });
const user = privateKeyToAccount(process.env.USER_KEY as `0x${string}`);

const res = await sendSponsored(publicClient, user, {
  to: targetContract,
  data: encodedCall,
  payer: gasketSponsor, // the sponsor pays the gas
});
if (!res.broadcast) console.log(res.preflight.reason ?? res.preflight.steps); // why it was not sent
```

## Gated access with a voucher

```ts
import { gasketAbi, signVoucher, voucherFor } from "@gasket/sdk";

const epoch = await publicClient.readContract({ address: gasketSponsor, abi: gasketAbi, functionName: "currentEpoch" });
const v = voucherFor({ sender: user.address, to: targetContract, data: encodedCall,
  maxGasLimit: 300_000n, maxFeePerGas: 2_000_000_000n, expiryEpoch: epoch + 1n, nonce: 1n });
const { payerData } = await signVoucher(voucherSigner, 688689, gasketSponsor, v);
// pass payerData to sendSponsored
```

## Notes

- Keys stay in the caller's `LocalAccount`; the SDK never logs or sends them anywhere.
- Fees: sponsored transactions are sent with `maxPriorityFeePerGas = 0` and `maxFeePerGas` = the latest base fee, as real Atlantic `0x53` transactions are.
- Tests: `pnpm --filter @gasket/sdk test` (35 tests; five start a local anvil and are skipped without it).
