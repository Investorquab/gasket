import { describe, it, expect, vi } from "vitest";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { encodeFunctionData, getAddress, parseAbi, parseGwei } from "viem";
import { voucherDigest } from "@gasket/sdk";
import { type GasStationConfig, type VoucherRequest, handleVoucherRequest, priceFor } from "../src/service.js";
import { type Authorization, type PaymentPayload, TRANSFER_WITH_AUTHORIZATION_TYPES, assetDomain, encodePaymentHeader } from "../src/x402.js";

const signer = privateKeyToAccount(generatePrivateKey()); // Gasket voucher signer
const payer = privateKeyToAccount(generatePrivateKey()); // the agent paying USDC
const sponsor = getAddress("0x7cc3fcc82c8ff8d12af274970d85a70a27864817");
const payTo = getAddress("0x000000000000000000000000000000000000cAFe");
const counter = getAddress("0x00000000000000000000000000000000C0DECaFe");

const req: VoucherRequest = {
  sender: getAddress("0x000000000000000000000000000000000000a11C"),
  to: counter,
  data: encodeFunctionData({ abi: parseAbi(["function increment(uint256)"]), functionName: "increment", args: [1n] }),
  maxGasLimit: 100_000n,
  maxFeePerGas: parseGwei("1"),
};

function cfg(settle = vi.fn(async () => ({ txHash: ("0x" + "ab".repeat(32)) as `0x${string}` }))): GasStationConfig {
  return { signer, chainId: 688689, sponsor, payTo, priceUsdc: "0.01", settle, currentEpoch: () => 5n, nextNonce: () => 1n };
}

async function payHeader(c: GasStationConfig, over: Partial<Authorization> = {}, now = 1000): Promise<string> {
  const reqs = priceFor(c, req);
  const auth: Authorization = {
    from: payer.address,
    to: payTo,
    value: reqs.maxAmountRequired,
    validAfter: "0",
    validBefore: String(now + 60),
    nonce: `0x${"22".repeat(32)}`,
    ...over,
  };
  const signature = await payer.signTypedData({
    domain: assetDomain(reqs),
    types: TRANSFER_WITH_AUTHORIZATION_TYPES,
    primaryType: "TransferWithAuthorization",
    message: {
      from: auth.from,
      to: auth.to,
      value: BigInt(auth.value),
      validAfter: BigInt(auth.validAfter),
      validBefore: BigInt(auth.validBefore),
      nonce: auth.nonce,
    },
  });
  const payload: PaymentPayload = { x402Version: 1, scheme: "exact", network: reqs.network, payload: { signature, authorization: auth } };
  return encodePaymentHeader(payload);
}

describe("gas station handler", () => {
  it("quotes 402 with the price when unpaid", async () => {
    const r = await handleVoucherRequest(cfg(), req);
    expect(r.status).toBe(402);
    if (r.status === 402) expect(r.body.accepts[0]!.maxAmountRequired).toBe("10000");
  });

  it("settles payment and issues a signed voucher bound to the call", async () => {
    const settle = vi.fn(async () => ({ txHash: ("0x" + "ab".repeat(32)) as `0x${string}` }));
    const c = cfg(settle);
    const r = await handleVoucherRequest(c, req, await payHeader(c), { now: 1000 });
    expect(r.status).toBe(200);
    if (r.status === 200) {
      expect(settle).toHaveBeenCalledOnce();
      expect(r.body.voucher.sender).toBe(req.sender);
      expect(r.body.voucher.expiryEpoch).toBe(6n); // currentEpoch 5 + 1
      expect(r.body.signature).toMatch(/^0x[0-9a-f]{130}$/);
      expect(r.body.payerData.length).toBeGreaterThan(2);
      expect(voucherDigest(688689, sponsor, r.body.voucher)).toMatch(/^0x[0-9a-f]{64}$/);
    }
  });

  it("refuses to issue when the payment is short, and never settles", async () => {
    const settle = vi.fn(async () => ({}));
    const c = cfg(settle);
    const r = await handleVoucherRequest(c, req, await payHeader(c, { value: "1" }), { now: 1000 });
    expect(r.status).toBe(402);
    expect(settle).not.toHaveBeenCalled();
  });
});
