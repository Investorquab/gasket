import { type Chain, defineChain } from "viem";

/** The Pharos Atlantic testnet as a viem chain. */
export function atlantic(rpcUrl: string, chainId = 688689): Chain {
  return defineChain({
    id: chainId,
    name: "Pharos Atlantic",
    nativeCurrency: { name: "PHRS", symbol: "PHRS", decimals: 18 },
    rpcUrls: { default: { http: [rpcUrl] } },
  });
}
