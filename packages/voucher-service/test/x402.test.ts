import { describe, it, expect } from "vitest";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { getAddress } from "viem";
import {
  type Authorization,
  type PaymentPayload,
  TRANSFER_WITH_AUTHORIZATION_TYPES,
  assetDomain,
  build402,
  decodePaymentHeader,
  encodePaymentHeader,
  verifyPayment,
  voucherPrice,
} from "../src/x402.js";

const payer = privateKeyToAccount(generatePrivateKey());
const payTo = getAddress("0x000000000000000000000000000000000000bEEF");
const reqs = voucherPrice({ payTo, priceUsdc: "0.01", resource: "voucher:increment" });

async function signedPayload(over: Partial<Authorization> = {}, now = 1000): Promise<PaymentPayload> {
  const auth: Authorization = {
    from: payer.address,
    to: payTo,
    value: reqs.maxAmountRequired,
    validAfter: "0",
    validBefore: String(now + 60),
    nonce: `0x${"11".repeat(32)}`,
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
  return { x402Version: 1, scheme: "exact", network: reqs.network, payload: { signature, authorization: auth } };
}

describe("x402 pricing and the 402 body", () => {
  it("prices a voucher in USDC base units", () => {
    expect(reqs.maxAmountRequired).toBe("10000"); // 0.01 USDC at 6 decimals
    expect(build402(reqs).accepts[0]!.payTo).toBe(payTo);
    expect(build402(reqs).x402Version).toBe(1);
  });

  it("round-trips the X-PAYMENT header", async () => {
    const p = await signedPayload();
    expect(decodePaymentHeader(encodePaymentHeader(p))).toEqual(p);
  });
});

describe("verifyPayment", () => {
  it("accepts a correctly signed authorization", async () => {
    const r = await verifyPayment(reqs, await signedPayload({}, 1000), { now: 1000 });
    expect(r.ok).toBe(true);
    expect(r.from).toBe(payer.address);
  });

  it("rejects wrong recipient, short amount, expiry and a tampered signer", async () => {
    const wrongTo = await signedPayload({ to: getAddress("0x00000000000000000000000000000000DeaDBeef") });
    expect((await verifyPayment(reqs, wrongTo, { now: 1000 })).reason).toBe("wrong-recipient");

    expect((await verifyPayment(reqs, await signedPayload({ value: "1" }), { now: 1000 })).reason).toBe("insufficient-amount");

    expect((await verifyPayment(reqs, await signedPayload({ validBefore: "500" }), { now: 1000 })).reason).toBe("expired");

    const tampered = await signedPayload();
    tampered.payload.authorization.from = getAddress("0x00000000000000000000000000000000DeaDBeef");
    expect((await verifyPayment(reqs, tampered, { now: 1000 })).reason).toBe("bad-signature");
  });
});
