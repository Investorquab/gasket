#!/usr/bin/env node
/**
 * The Gasket gas station as a small HTTP server: POST /voucher with a VoucherRequest body and an optional
 * X-PAYMENT header. Unpaid requests get 402 with the price; paid requests get a signed Gasket voucher.
 *
 * Config is read from the environment so it stays reproducible and holds no secrets in code. Run it locally;
 * it is not meant to be a hosted dependency.
 */
import { createServer } from "node:http";
import { type Address, createPublicClient, createWalletClient, getAddress, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { gasketAbi } from "@gasket/sdk";
import { atlantic } from "./chain.js";
import { type GasStationConfig, type VoucherRequest, handleVoucherRequest } from "./service.js";
import { onchainSettle, trustSettle } from "./settle.js";

function env(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback;
  if (v === undefined) throw new Error(`missing env ${name}`);
  return v;
}

const rpc = env("PHAROS_RPC_URL", "https://atlantic.dplabs-internal.com");
const chainId = Number(env("CHAIN_ID", "688689"));
const chain = atlantic(rpc, chainId);
const pub = createPublicClient({ chain, transport: http(rpc) });

const signer = privateKeyToAccount(env("VOUCHER_SIGNER_PRIVATE_KEY") as `0x${string}`);
const sponsor = getAddress(env("SPONSOR"));
const payTo = getAddress(env("PAY_TO", signer.address)) as Address;
const usdc = getAddress(env("USDC", "0xcfC8330f4BCAB529c625D12781b1C19466A9Fc8B")) as Address;
const price = env("PRICE_USDC", "0.01");
const port = Number(env("PORT", "8402"));
const settleMode = env("SETTLE", "trust");

const settle =
  settleMode === "onchain"
    ? onchainSettle(
        createWalletClient({ account: privateKeyToAccount(env("SUBMITTER_PRIVATE_KEY") as `0x${string}`), chain, transport: http(rpc) }),
        usdc,
      )
    : trustSettle;

const cfg: GasStationConfig = {
  signer,
  chainId,
  sponsor,
  payTo,
  priceUsdc: price,
  settle,
  currentEpoch: () => pub.readContract({ address: sponsor, abi: gasketAbi, functionName: "currentEpoch" }) as Promise<bigint>,
};

const json = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x));

const server = createServer((reqMsg, res) => {
  if (reqMsg.method !== "POST" || !reqMsg.url?.startsWith("/voucher")) {
    res.writeHead(404, { "content-type": "application/json" }).end(json({ error: "POST /voucher" }));
    return;
  }
  let body = "";
  reqMsg.on("data", (c) => {
    body += c;
  });
  reqMsg.on("end", async () => {
    try {
      const req = JSON.parse(body) as VoucherRequest;
      const header = reqMsg.headers["x-payment"];
      const out = await handleVoucherRequest(cfg, req, typeof header === "string" ? header : undefined);
      res.writeHead(out.status, { "content-type": "application/json" }).end(json(out.body));
    } catch (e) {
      res.writeHead(400, { "content-type": "application/json" }).end(json({ error: e instanceof Error ? e.message : String(e) }));
    }
  });
});

server.listen(port, () => console.log(`Gasket gas station on http://localhost:${port}/voucher  (settle: ${settleMode})`));
