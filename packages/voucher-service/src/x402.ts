/**
 * The x402 "exact" payment scheme over EIP-3009 (USDC transferWithAuthorization), used by the Gasket gas
 * station to charge for a sponsorship voucher. Pure and offline-testable: no chain calls here. Settlement
 * (submitting the authorization on-chain) is a separate, injectable step (see settle.ts).
 *
 * Shapes follow the x402 spec: a 402 response carries `accepts: PaymentRequirements[]`; the client replies with
 * an `X-PAYMENT` header, base64(JSON) of a PaymentPayload. Atlantic USDC (0xcfC8...Fc8B) supports EIP-3009.
 */
import { type Address, type Hex, getAddress, recoverTypedDataAddress } from "viem";

export const ATLANTIC_USDC: Address = "0xcfC8330f4BCAB529c625D12781b1C19466A9Fc8B";
export const X402_NETWORK = "pharos-atlantic";
export const X402_VERSION = 1;

/** What the server will accept as payment for one resource (here: a voucher). Amounts are USDC base units. */
export interface PaymentRequirements {
  scheme: "exact";
  network: string;
  chainId: number;
  asset: Address; // the USDC contract
  payTo: Address; // where the money goes
  maxAmountRequired: string; // USDC base units (6 decimals)
  resource: string; // the thing being bought, e.g. "voucher:increment"
  description: string;
  maxTimeoutSeconds: number;
  extra?: { name: string; version: string }; // the asset's EIP-712 domain (USDC: name "USDC", version "2")
}

/** An EIP-3009 TransferWithAuthorization the payer signs so anyone can submit the USDC transfer for them. */
export interface Authorization {
  from: Address;
  to: Address;
  value: string; // USDC base units
  validAfter: string; // unix seconds
  validBefore: string; // unix seconds
  nonce: Hex; // 32 bytes, single use at the token
}

/** The decoded X-PAYMENT header. */
export interface PaymentPayload {
  x402Version: number;
  scheme: "exact";
  network: string;
  payload: { signature: Hex; authorization: Authorization };
}

export const TRANSFER_WITH_AUTHORIZATION_TYPES = {
  TransferWithAuthorization: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" },
  ],
} as const;

export function assetDomain(reqs: PaymentRequirements) {
  return {
    name: reqs.extra?.name ?? "USDC",
    version: reqs.extra?.version ?? "2",
    chainId: BigInt(reqs.chainId),
    verifyingContract: reqs.asset,
  } as const;
}

/** Build the price for one voucher. `priceUsdc` is a whole-USDC string like "0.01". */
export function voucherPrice(args: {
  payTo: Address;
  priceUsdc: string;
  resource: string;
  chainId?: number;
  asset?: Address;
  maxTimeoutSeconds?: number;
}): PaymentRequirements {
  const decimals = 6n;
  const [whole = "0", frac = ""] = args.priceUsdc.split(".");
  const base = BigInt(whole) * 10n ** decimals + BigInt((frac + "000000").slice(0, Number(decimals)) || "0");
  return {
    scheme: "exact",
    network: X402_NETWORK,
    chainId: args.chainId ?? 688689,
    asset: args.asset ?? ATLANTIC_USDC,
    payTo: getAddress(args.payTo),
    maxAmountRequired: base.toString(),
    resource: args.resource,
    description: `Gasket sponsorship voucher for ${args.resource}`,
    maxTimeoutSeconds: args.maxTimeoutSeconds ?? 120,
    extra: { name: "USDC", version: "2" },
  };
}

/** The body of a 402 Payment Required response. */
export function build402(reqs: PaymentRequirements, error = "payment required") {
  return { x402Version: X402_VERSION, accepts: [reqs], error };
}

export function encodePaymentHeader(payload: PaymentPayload): string {
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64");
}

export function decodePaymentHeader(header: string): PaymentPayload {
  return JSON.parse(Buffer.from(header, "base64").toString("utf8")) as PaymentPayload;
}

export interface VerifyResult {
  ok: boolean;
  reason?: string;
  from?: Address;
}

/**
 * Verify a payment against the requirements: scheme/network, recipient, amount, time window, and the EIP-3009
 * signature. Pure (crypto only); it does not check the on-chain nonce or balance, which settlement does.
 */
export async function verifyPayment(
  reqs: PaymentRequirements,
  payload: PaymentPayload,
  opts?: { now?: number },
): Promise<VerifyResult> {
  if (payload.scheme !== reqs.scheme) return { ok: false, reason: "scheme-mismatch" };
  if (payload.network !== reqs.network) return { ok: false, reason: "network-mismatch" };
  const a = payload.payload.authorization;
  if (getAddress(a.to) !== getAddress(reqs.payTo)) return { ok: false, reason: "wrong-recipient" };
  if (BigInt(a.value) < BigInt(reqs.maxAmountRequired)) return { ok: false, reason: "insufficient-amount" };
  const now = BigInt(opts?.now ?? Math.floor(Date.now() / 1000));
  if (BigInt(a.validAfter) > now) return { ok: false, reason: "not-yet-valid" };
  if (BigInt(a.validBefore) <= now) return { ok: false, reason: "expired" };

  let recovered: Address;
  try {
    recovered = await recoverTypedDataAddress({
      domain: assetDomain(reqs),
      types: TRANSFER_WITH_AUTHORIZATION_TYPES,
      primaryType: "TransferWithAuthorization",
      message: {
        from: a.from,
        to: a.to,
        value: BigInt(a.value),
        validAfter: BigInt(a.validAfter),
        validBefore: BigInt(a.validBefore),
        nonce: a.nonce,
      },
      signature: payload.payload.signature,
    });
  } catch {
    return { ok: false, reason: "bad-signature" };
  }
  if (getAddress(recovered) !== getAddress(a.from)) return { ok: false, reason: "bad-signature" };
  return { ok: true, from: getAddress(a.from) };
}
