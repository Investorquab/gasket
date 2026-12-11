/**
 * The Gasket gas station: a framework-agnostic handler that sells one Gasket sponsorship voucher per paid
 * x402 request. Give it a request for a voucher and an optional X-PAYMENT header; it either answers 402 with
 * the price, or verifies + settles the USDC payment and returns an EOA-signed voucher (via @gasket/sdk).
 *
 * Every chain-touching dependency (settlement, the current epoch) is injected, so the whole handler runs and
 * tests offline. `src/server.ts` wraps it in an HTTP server; `src/agent.ts` is a client that pays and spends.
 */
import { type Address, type Hex, slice } from "viem";
import type { LocalAccount } from "viem/accounts";
import { type Voucher, signVoucher, voucherFor } from "@gasket/sdk";
import { type PaymentPayload, build402, decodePaymentHeader, verifyPayment, voucherPrice } from "./x402.js";

export interface GasStationConfig {
  signer: LocalAccount; // the Gasket voucher signer (EOA)
  chainId: number;
  sponsor: Address; // GasketSponsor address (EIP-712 verifyingContract)
  payTo: Address; // where USDC payments go
  priceUsdc: string; // price per voucher, whole USDC (e.g. "0.01")
  settle: (payload: PaymentPayload) => Promise<{ txHash?: Hex }>; // submit the EIP-3009 transfer on-chain
  currentEpoch: () => Promise<bigint> | bigint; // the sponsor's epoch, for the voucher's expiry
  nextNonce?: () => bigint; // voucher nonce (single use per signer)
}

export interface VoucherRequest {
  sender: Address;
  to: Address;
  data: Hex;
  maxGasLimit: string | bigint;
  maxFeePerGas: string | bigint;
}

export type VoucherResponse =
  | { status: 402; body: ReturnType<typeof build402> }
  | { status: 400; body: { error: string } }
  | { status: 200; body: { voucher: Voucher; signature: Hex; payerData: Hex; settlement: { txHash?: Hex } } };

function selectorOf(data: Hex): Hex {
  return data.length >= 10 ? slice(data, 0, 4) : "0x00000000";
}

/** The x402 payment requirements for one voucher request. */
export function priceFor(cfg: GasStationConfig, req: VoucherRequest) {
  return voucherPrice({
    payTo: cfg.payTo,
    priceUsdc: cfg.priceUsdc,
    resource: `voucher:${selectorOf(req.data)}`,
    chainId: cfg.chainId,
  });
}

export async function handleVoucherRequest(
  cfg: GasStationConfig,
  req: VoucherRequest,
  paymentHeader?: string,
  opts?: { now?: number },
): Promise<VoucherResponse> {
  const reqs = priceFor(cfg, req);
  if (!paymentHeader) return { status: 402, body: build402(reqs, "payment required: pay to receive a voucher") };

  let payload: PaymentPayload;
  try {
    payload = decodePaymentHeader(paymentHeader);
  } catch {
    return { status: 400, body: { error: "malformed X-PAYMENT header" } };
  }

  const v = await verifyPayment(reqs, payload, opts);
  if (!v.ok) return { status: 402, body: build402(reqs, `payment invalid: ${v.reason}`) };

  let settlement: { txHash?: Hex };
  try {
    settlement = await cfg.settle(payload);
  } catch (e) {
    return { status: 402, body: build402(reqs, `settlement failed: ${e instanceof Error ? e.message : String(e)}`) };
  }

  const epoch = await cfg.currentEpoch();
  const nonce = (cfg.nextNonce ?? (() => BigInt(Date.now()) * 1000n + BigInt(Math.floor(Math.random() * 1000))))();
  const voucher = voucherFor({
    sender: req.sender,
    to: req.to,
    data: req.data,
    maxGasLimit: BigInt(req.maxGasLimit),
    maxFeePerGas: BigInt(req.maxFeePerGas),
    expiryEpoch: epoch + 1n,
    nonce,
  });
  const signed = await signVoucher(cfg.signer, cfg.chainId, cfg.sponsor, voucher);
  return { status: 200, body: { voucher, signature: signed.signature, payerData: signed.payerData, settlement } };
}
