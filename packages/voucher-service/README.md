# @gasket/voucher-service

An **x402 gas station** for Gasket: an agent pays a little USDC over [x402](https://www.x402.org/) and gets back an EOA-signed Gasket voucher it can spend on a sponsored (0x53) transaction. The agent never spends PHRS on gas.

**Status:** built and unit-tested offline (7 tests); not yet run end to end on Atlantic. It needs a sponsor in VOUCHER mode (in OPEN mode a voucher changes nothing), and the agent's address must exist on-chain once: Atlantic refuses a never-used address (errcode 80004), even when the sponsor pays.

Part of [Gasket](../../README.md). Landing page: https://gasket-demo.vercel.app

This is the off-chain half of Gasket's R5 vouchers. It never touches `willPay`, so it does not affect the on-chain sponsor policy: the voucher it issues is an ordinary EOA-signed Gasket voucher.

## Why it is built this way

Reviewers reproduce submissions with fresh accounts, so anything tied to a private server fails. This package is **not a hosted dependency**: you run it locally. Every chain-touching step is injected, the core logic is unit-tested offline, and the server and agent read all config from the environment (no secrets in code).

## The flow

```
agent                         gas station (/voucher)                 chain
  | --- POST voucher req ------> |                                     |
  | <-- 402 + price (x402) ----- |                                     |
  | -- sign EIP-3009 USDC auth   |                                     |
  | --- POST + X-PAYMENT ------> | verify + settle (USDC) ---------->  |
  | <-- 200 + signed voucher --- | sign Gasket voucher (EOA)           |
  | -- send 0x53 with the voucher payerData ------------------------>  |
```

- **Payment**: the x402 "exact" scheme over EIP-3009 `transferWithAuthorization`. Atlantic USDC (`0xcfC8330f4BCAB529c625D12781b1C19466A9Fc8B`) supports it.
- **Settlement**: `trust` (accept the signed authorization, settle out of band or demo) or `onchain` (submit the authorization to USDC; the submitter pays gas). Set with `SETTLE`.
- **Voucher**: issued with `@gasket/sdk` (`voucherFor` + `signVoucher`), bound to the exact call, expiring at `currentEpoch + 1`.

## Run it locally

Serve the gas station (owner of the voucher signer key):

```bash
SPONSOR=0xYourGasketSponsor \
VOUCHER_SIGNER_PRIVATE_KEY=0x... \
PAY_TO=0xWhereUsdcGoes \
PRICE_USDC=0.01 \
SETTLE=trust \
pnpm --filter @gasket/voucher-service serve
```

Run the agent (it holds USDC, pays for its voucher, and sends the 0x53 without spending PHRS on gas):

```bash
SERVICE_URL=http://localhost:8402 \
SPONSOR=0xYourGasketSponsor \
COUNTER=0xTargetContract \
PRIVATE_KEY=0x... \
pnpm --filter @gasket/voucher-service agent
```

## Environment

| Var | Used by | Meaning |
| --- | --- | --- |
| `PHAROS_RPC_URL` | both | RPC (default public Atlantic) |
| `CHAIN_ID` | both | default 688689 |
| `SPONSOR` | both | GasketSponsor address |
| `VOUCHER_SIGNER_PRIVATE_KEY` | serve | the Gasket voucher signer (EOA) |
| `PAY_TO` | serve | USDC recipient (default: the signer) |
| `PRICE_USDC` | serve | price per voucher, whole USDC |
| `SETTLE` | serve | `trust` or `onchain` |
| `SUBMITTER_PRIVATE_KEY` | serve (onchain) | submits the EIP-3009 transfer |
| `USDC` | serve | token (default Atlantic USDC) |
| `PORT` | serve | default 8402 |
| `SERVICE_URL` | agent | the gas station URL |
| `COUNTER` | agent | the sponsored target |
| `PRIVATE_KEY` | agent | the agent (sends 0x53, pays USDC) |

Keys are read from the environment only, never committed.

## Tested

`pnpm --filter @gasket/voucher-service test` (7 tests) runs the offline core: x402 pricing and the 402 body, the X-PAYMENT round trip, EIP-3009 verification (recipient, amount, expiry, signature), and the full handler (quote, verify, settle, issue a signed voucher; refuse and never settle on short payment).
