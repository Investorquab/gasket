import { type Address, type Chain, defineChain } from "viem";

/** Pharos Atlantic testnet. Values from the challenge page and checked over RPC on 2026-12-07. */
export const pharosAtlantic: Chain = defineChain({
  id: 688689,
  name: "Pharos Atlantic Testnet",
  nativeCurrency: { name: "PHRS", symbol: "PHRS", decimals: 18 },
  rpcUrls: { default: { http: ["https://atlantic.dplabs-internal.com"] } },
  blockExplorers: { default: { name: "PharosScan", url: "https://atlantic.pharosscan.xyz" } },
  testnet: true,
});

export const ATLANTIC = {
  chainId: 688689,
  rpc: "https://atlantic.dplabs-internal.com",
  explorer: "https://atlantic.pharosscan.xyz",
  sponsorRegistry: "0x6971878d08a820dcd2ac83a879752788ade4f6c5" as Address,
  faucetSponsor: "0x0873E89858D3B08da1B7Bd63a8846a12FfdB1356" as Address,
  targetedSponsor: "0x78e4F60a08118F57b63f063bAC296cC38a4adA66" as Address,
  /** Step 2 (opened 2026-12-10): the shared sponsor that carries the A/B/C quotas on ChallengeSponsor,
   *  and ReferenceApp, its only allowed target. The B control is ReferenceApp.run(1) paid by ChallengeSponsor.
   *  Addresses from the Step 2 guide and starter kit v0.20.0 (docs/research/RESEARCH.md, 2026-12-10). */
  challengeSponsor: "0xfa219F1493D5ee63cEbC266327E40F0A299D431B" as Address,
  referenceApp: "0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983" as Address,
  /** Public RPC limits: eth_getLogs spans at most 1,000 blocks; about 500 requests per 5 minutes. */
  maxLogRange: 999n,
} as const;

/** Default gas headroom over eth_estimateGas, in basis points (12000 = +20%), as in the starter kit. */
export const GAS_BUFFER_BPS = 12_000n;

export const txUrl = (hash: string) => `${ATLANTIC.explorer}/tx/${hash}`;
export const addressUrl = (address: string) => `${ATLANTIC.explorer}/address/${address}`;
