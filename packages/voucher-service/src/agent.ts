#!/usr/bin/env node
/**
 * The gas-station agent: an account that pays for its gas in USDC by buying its own sponsorship. It asks the service for a voucher,
 * gets a 402, pays the price with a signed EIP-3009 USDC authorization, receives the voucher, and spends it by
 * sending a sponsored (0x53) transaction through the Gasket SDK.
 *
 * Config from the environment. Run it against a locally running `pnpm --filter @gasket/voucher-service serve`.
 */
import { createPublicClient, encodeFunctionData, getAddress, http, parseAbi, parseGwei } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sendSponsored } from "@gasket/sdk";
import { atlantic } from "./chain.js";
import { type Authorization, type PaymentPayload, type PaymentRequirements, TRANSFER_WITH_AUTHORIZATION_TYPES, assetDomain, encodePaymentHeader } from "./x402.js";

function env(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback;
  if (v === undefined) throw new Error(`missing env ${name}`);
  return v;
}

const randomNonce = (): `0x${string}` =>
  `0x${Array.from(crypto.getRandomValues(new Uint8Array(32)))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")}`;

const rpc = env("PHAROS_RPC_URL", "https://atlantic.dplabs-internal.com");
const chain = atlantic(rpc, Number(env("CHAIN_ID", "688689")));
const pub = createPublicClient({ chain, transport: http(rpc) });
const service = env("SERVICE_URL", "http://localhost:8402");
const account = privateKeyToAccount(env("PRIVATE_KEY") as `0x${string}`); // sends the 0x53 and pays the USDC
const sponsor = getAddress(env("SPONSOR"));
const counter = getAddress(env("COUNTER"));

const data = encodeFunctionData({ abi: parseAbi(["function increment(uint256)"]), functionName: "increment", args: [1n] });
const voucherReq = { sender: account.address, to: counter, data, maxGasLimit: "200000", maxFeePerGas: parseGwei("2").toString() };

async function postVoucher(header?: string): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(`${service}/voucher`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(header ? { "x-payment": header } : {}) },
    body: JSON.stringify(voucherReq),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

async function main() {
  // 1. ask for a voucher; expect a 402 with the price.
  const quote = await postVoucher();
  if (quote.status !== 402) throw new Error(`expected 402, got ${quote.status}: ${JSON.stringify(quote.body)}`);
  const reqs = (quote.body.accepts as PaymentRequirements[])[0]!;
  console.log(`price: ${reqs.maxAmountRequired} base units to ${reqs.payTo} (asset ${reqs.asset})`);

  // 2. sign an EIP-3009 authorization paying the price.
  const now = Math.floor(Date.now() / 1000);
  const auth: Authorization = {
    from: account.address,
    to: reqs.payTo,
    value: reqs.maxAmountRequired,
    validAfter: "0",
    validBefore: String(now + reqs.maxTimeoutSeconds),
    nonce: randomNonce(),
  };
  const signature = await account.signTypedData({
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

  // 3. re-request with payment; receive the voucher payerData.
  const paid = await postVoucher(encodePaymentHeader(payload));
  if (paid.status !== 200) throw new Error(`payment rejected: ${JSON.stringify(paid.body)}`);
  const payerData = paid.body.payerData as `0x${string}`;
  console.log(`voucher issued (expiryEpoch ${String(paid.body.voucher && (paid.body.voucher as Record<string, unknown>).expiryEpoch)})`);

  // 4. spend it: send the sponsored 0x53.
  const result = await sendSponsored(pub, account, { to: counter, data, payer: sponsor, payerData, maxFeePerGas: parseGwei("2") });
  console.log(result.hash ? `sponsored tx ${result.hash}` : `not sent: ${result.error ?? "preflight failed"}`);
}

main().catch((e) => {
  console.error(`error: ${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 1;
});
